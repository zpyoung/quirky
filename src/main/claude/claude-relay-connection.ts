import type { Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { constants } from 'node:os'
import { providerDiagnostic, withProviderDiagnostic } from '../../shared/agent-session-failure'
import type { ProviderRelayExit } from '../daemon/daemon-provider-relay-protocol'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import { isProviderRecord } from '../provider-process/provider-json-record'
import { providerStderrForDisplay } from '../provider-process/provider-spawn-failure-report'
import type { StructuredProviderRelayPlacement } from '../runtime/structured-provider-relay'
import { createClaudeControlSurface } from './claude-agent-sdk-control-requests'
import {
  claudeUnwrittenUserMessageError,
  type ClaudeUserMessageQueue
} from './claude-agent-sdk-user-message-queue'
import { createClaudeKeptRelayProtocol } from './claude-kept-relay-protocol'
import type { ClaudeRelaySdkChild } from './claude-relay-sdk-child'
import { ProviderRelayTransport } from '../provider-relay/provider-relay-transport'
import type {
  ClaudeChildExitVerdict,
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from './claude-stream-json-connection'

export type OpenClaudeRelay = (
  launch?: ProviderProcessLaunch,
  inheritedEnv?: NodeJS.ProcessEnv
) => Promise<StructuredProviderRelayPlacement | null>

function parseRelayFrame(line: string): Record<string, unknown> {
  const frame: unknown = JSON.parse(line)
  if (!isProviderRecord(frame)) {
    throw new Error('Claude relay yielded a non-object message')
  }
  return frame
}

function exitError(exit: ProviderRelayExit, stderr: string): Error {
  const status = exit.signal === null ? `code ${exit.code ?? 'unknown'}` : `signal ${exit.signal}`
  const detail = providerStderrForDisplay(stderr).trim()
  const reason = exit.error ? `: ${exit.error}` : ''
  return withProviderDiagnostic(
    new Error(`claude stream-json exited (${status})${reason}${detail ? `: ${detail}` : ''}`),
    providerDiagnostic([status, detail].filter(Boolean).join('\n'), 'log')
  )
}

function isSignal(signal: string | null): signal is NodeJS.Signals {
  return signal !== null && Object.hasOwn(constants.signals, signal)
}

function relayConnection(
  relay: ProviderRelayTransport,
  api: Omit<ClaudeStreamJsonConnection, 'pid' | 'closed' | 'exitVerdict' | 'close' | 'relay'>,
  beforeClose?: () => void
): ClaudeStreamJsonConnection {
  return {
    ...api,
    pid: relay.placement.pid,
    get closed() {
      return relay.closeRequested || !relay.reachable
    },
    get exitVerdict(): ClaudeChildExitVerdict {
      const root = relay.exited ? 'exited' : relay.reachable ? 'live' : 'unverifiable'
      return { root, tree: root === 'live' ? 'live' : 'unverifiable' }
    },
    relay,
    close: () => {
      beforeClose?.()
      return relay.close()
    }
  }
}

/** An adopted child has already initialized; only the protocol, not the SDK query, is rebound. */
export async function openKeptClaudeRelayConnection(
  placement: StructuredProviderRelayPlacement,
  handlers: ClaudeStreamJsonConnectionHandlers
): Promise<ClaudeStreamJsonConnection> {
  let relay: ProviderRelayTransport
  const protocol = createClaudeKeptRelayProtocol({ handlers, write: (line) => relay.write(line) })
  relay = new ProviderRelayTransport(placement, {
    data: (seq, line, replayed) => {
      const frame = parseRelayFrame(line)
      // The daemon delivers still-pending requests separately, even past the acknowledged cursor.
      if (!(replayed && frame.type === 'control_request')) {
        protocol.accept(frame, 'data')
      }
      relay.taken(seq)
    },
    pending: (line) => protocol.accept(parseRelayFrame(line), 'pending'),
    initialize: (line) => protocol.accept(parseRelayFrame(line), 'initialize'),
    ended: (exit) => {
      const error = exitError(exit, relay.stderrTail())
      protocol.end(error)
      const expected = relay.closeRequested
      void relay.settleOutput().finally(() => handlers.onExit?.(error, { expected }))
    },
    fault: (error) => {
      protocol.end(error)
      handlers.onFault?.(error)
    },
    release: () => protocol.end(new Error('Claude relay reader was released'))
  })
  await relay.attach()
  return relayConnection(relay, {
    ...protocol.control,
    send: protocol.send,
    pauseReading: relay.pause,
    resumeReading: relay.resume
  })
}

export type ClaudeSdkRelayBinding = {
  relay: ProviderRelayTransport
  readExit(): ProviderRelayExit | undefined
  /** A lost relay proves its exit only after the SDK reader has already closed. */
  exited: Promise<ProviderRelayExit>
}

export function wireClaudeSdkRelay(
  placement: StructuredProviderRelayPlacement,
  child: ClaudeRelaySdkChild,
  handlers: ClaudeStreamJsonConnectionHandlers
): ClaudeSdkRelayBinding {
  let observedExit: ProviderRelayExit | undefined
  const exited = Promise.withResolvers<ProviderRelayExit>()
  const relay = new ProviderRelayTransport(placement, {
    data: child.data,
    fault: (error) => {
      handlers.onFault?.(error)
      child.fail(error)
    },
    ended: (exit) => {
      observedExit = exit
      exited.resolve(exit)
      child.exited(exit.code, isSignal(exit.signal) ? exit.signal : null)
    },
    release: child.release
  })
  return { relay, readExit: () => observedExit, exited: exited.promise }
}

export function connectClaudeSdkRelay(
  input: ClaudeSdkRelayBinding & {
    child: ClaudeRelaySdkChild
    query: Query
    inbox: ClaudeUserMessageQueue
    handlers: ClaudeStreamJsonConnectionHandlers
  }
): ClaudeStreamJsonConnection {
  const { relay, readExit, exited, child, query, inbox, handlers } = input
  let barrier: PromiseWithResolvers<void> | undefined
  const resumeReading = (): void => {
    barrier?.resolve()
    barrier = undefined
  }
  void (async () => {
    try {
      for await (const message of query) {
        if (barrier) {
          await Promise.race([barrier.promise, relay.released])
        }
        if (!relay.reachable) {
          break
        }
        if (!isProviderRecord(message)) {
          throw new Error('claude stream-json yielded a non-object message')
        }
        handlers.onMessage?.(message)
        child.handled(message)
      }
      if (!relay.closeRequested && relay.reachable && !relay.exited) {
        relay.fail(new Error('Claude SDK reader ended without a provider exit'))
      }
    } catch (error) {
      if (!relay.closeRequested && relay.reachable && !relay.exited) {
        relay.fail(error instanceof Error ? error : new Error(String(error)))
      }
    } finally {
      const observed = readExit()
      let error = observed
        ? exitError(observed, relay.stderrTail())
        : new Error('Claude relay reader closed')
      inbox.fail(error)
      if (!observed) {
        error = exitError(await exited, relay.stderrTail())
      }
      await relay.settleOutput()
      handlers.onExit?.(error, { expected: relay.closeRequested })
    }
  })()
  return relayConnection(
    relay,
    {
      ...createClaudeControlSurface(query),
      send: (message, beforeDispatch) => {
        if (relay.closeRequested || relay.exited || !relay.reachable) {
          return Promise.reject(
            claudeUnwrittenUserMessageError(new Error('Claude relay is closed'))
          )
        }
        // SAFETY: the structured dispatcher has mapped the content to the SDK user envelope.
        return inbox.push(message as unknown as SDKUserMessage, beforeDispatch)
      },
      pauseReading: () => {
        barrier ??= Promise.withResolvers<void>()
      },
      resumeReading
    },
    resumeReading
  )
}
