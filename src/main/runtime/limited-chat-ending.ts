import { leavesWorkRunning } from '../../shared/agent-status-child-work-liveness'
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
/** A timer may stand still while the Mac sleeps, so the wall clock is read again this often. */
const DEADLINE_CHECK_MS = 30_000

/** Watches the deadlines of limited chats, and stops an agent until its process is proven gone. */
export function createLimitedChatEndings(
  installed: () => StructuredAgentSessionHost | null
): StructuredAgentSessionLimitEndings {
  const deadlines = new Map<string, ReturnType<typeof setTimeout>>()
  const ending = new Set<string>()

  const later = (delayMs: number, task: () => void) => {
    const timer = setTimeout(task, Math.max(0, delayMs))
    timer.unref?.()
    return timer
  }

  /** True once no process is recorded that a stop could reach. No cause: its work was done. */
  const attempt = async (
    host: StructuredAgentSessionHost,
    sessionId: string,
    cause: AgentSessionLimitEnd | null,
    state: { isSaved: boolean }
  ): Promise<boolean> => {
    const record = host.deps.store.getRecord(sessionId)
    const bounds = record && readAgentSessionLaunchBounds(record)
    // A person wrote again in a chat the app had closed: that agent is not this one.
    const isRestarted = state.isSaved && bounds !== 'unreadable' && !bounds?.endedBy
    if (isRestarted || structuredSessionCloseSettled(sessionId)) {
      return true
    }
    if (cause) {
      // Saved before the first stop, so a crash in between can't start the agent again.
      await recordAgentSessionLimitEnd(host.deps.store, sessionId, cause)
      state.isSaved = true
    }
    // Not `closeStructuredAgentSessionChild`: a person who has the chat open keeps its tab.
    await host.close(sessionId, 'evict')
    return structuredSessionCloseSettled(sessionId)
  }

  const run = async (sessionId: string, cause: AgentSessionLimitEnd | null) => {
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

  const end = async (sessionId: string, cause: AgentSessionLimitEnd | null): Promise<void> => {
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

  /** An agent that has nothing left to do is stopped too, but the limit cut nothing short. */
  const endAtDeadline = async (sessionId: string): Promise<void> => {
    const host = installed()
    // A start holds the chat until it is done, so nothing may wait for one here.
    const isDone =
      host?.hasSession(sessionId) &&
      !(await host.isWorking(sessionId).catch(() => true)) &&
      !leavesWorkRunning(host.readStatusSummary(sessionId)?.children)
    await end(sessionId, isDone ? null : 'time')
  }

  const watch = (sessionId: string, deadlineAt: number): void => {
    clearTimeout(deadlines.get(sessionId))
    const leftMs = deadlineAt - Date.now()
    deadlines.set(
      sessionId,
      later(Math.min(leftMs, DEADLINE_CHECK_MS), () =>
        Date.now() < deadlineAt ? watch(sessionId, deadlineAt) : void endAtDeadline(sessionId)
      )
    )
  }

  return { watch, end }
}
