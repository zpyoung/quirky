import {
  readAgentSessionLaunchBounds,
  type AgentSessionLimitEnd
} from '../../shared/agent-session-launch-bounds'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import {
  recordAgentSessionLimitEnd,
  type StructuredAgentSessionLimitEndings
} from '../native-chat/agent-session-wire/structured-agent-session-limits'
import { structuredSessionCloseSettled } from './structured-worker-authority'

const RETRY_DELAYS_MS = [1_000, 5_000, 15_000]
const LATER_RETRY_MS = 60_000
/** Node fires a longer timer at once. */
const MAX_TIMER_MS = 2 ** 31 - 1

/** Watches the deadlines of limited chats, and stops an agent until its process is proven gone. */
export function createLimitedChatEndings(
  installed: () => StructuredAgentSessionHost | null
): StructuredAgentSessionLimitEndings {
  const deadlines = new Map<string, ReturnType<typeof setTimeout>>()
  const ending = new Set<string>()

  const later = (delayMs: number, task: () => void) => {
    const timer = setTimeout(task, Math.min(Math.max(0, delayMs), MAX_TIMER_MS))
    timer.unref?.()
    return timer
  }

  /** True once no process is recorded that a stop could reach. */
  const attempt = async (
    host: StructuredAgentSessionHost,
    sessionId: string,
    cause: AgentSessionLimitEnd,
    state: { isSaved: boolean }
  ): Promise<boolean> => {
    const record = host.deps.store.getRecord(sessionId)
    const bounds = record && readAgentSessionLaunchBounds(record)
    // A person wrote again in a chat the app had closed: that agent is not this one.
    const isRestarted = state.isSaved && bounds !== 'unreadable' && !bounds?.endedBy
    if (isRestarted || structuredSessionCloseSettled(sessionId)) {
      return true
    }
    // Saved before the first stop, so a crash in between can't start the agent again.
    await recordAgentSessionLimitEnd(host.deps.store, sessionId, cause)
    state.isSaved = true
    // Not `closeStructuredAgentSessionChild`: a person who has the chat open keeps its tab.
    await host.close(sessionId, 'evict')
    return structuredSessionCloseSettled(sessionId)
  }

  const run = async (sessionId: string, cause: AgentSessionLimitEnd) => {
    const state = { isSaved: false }
    const next = async (tries: number): Promise<void> => {
      const host = installed()
      const isDone =
        !host ||
        (await attempt(host, sessionId, cause, state).catch((error: unknown) => {
          host.deps.logger.warn('stopping a chat at its limit failed', {
            scope: 'chat-limit',
            sessionId,
            error
          })
          return false
        }))
      if (isDone) {
        ending.delete(sessionId)
        return
      }
      later(RETRY_DELAYS_MS[tries] ?? LATER_RETRY_MS, () => void next(tries + 1))
    }
    await next(0)
  }

  const end = async (sessionId: string, cause: AgentSessionLimitEnd): Promise<void> => {
    const record = installed()?.deps.store.getRecord(sessionId)
    const bounds = record ? readAgentSessionLaunchBounds(record) : null
    if (bounds === null || (cause === 'cost' && bounds !== 'unreadable' && !bounds.costMicros)) {
      return
    }
    clearTimeout(deadlines.get(sessionId))
    deadlines.delete(sessionId)
    if (!ending.has(sessionId)) {
      ending.add(sessionId)
      await run(sessionId, cause)
    }
  }

  const watch = (sessionId: string, deadlineAt: number): void => {
    clearTimeout(deadlines.get(sessionId))
    deadlines.set(
      sessionId,
      later(deadlineAt - Date.now(), () => void end(sessionId, 'time'))
    )
  }

  return { watch, end }
}
