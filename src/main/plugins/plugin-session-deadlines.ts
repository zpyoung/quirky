import { readAgentSessionLaunchBounds } from '../../shared/agent-session-launch-bounds'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { structuredSessionCloseSettled } from '../runtime/structured-worker-authority'
import { isChatLaunch, type LaunchRow } from './plugin-session-launches'
import { requireChatHost } from './plugin-session-runtime'

/**
 * Stops the agents of limited chats that an earlier run of Quirky left behind, such as after a
 * crash. In this run the host watches the deadlines itself. Never throws.
 */
export async function endLeftoverLimitedChats(
  runtime: QuirkyRuntimeService,
  launches: () => Promise<LaunchRow[]>
): Promise<void> {
  try {
    if (!(await launches()).some(isChatLaunch)) {
      return
    }
    const host = await requireChatHost(runtime)
    for (const record of host.deps.store.listRecords()) {
      const bounds = readAgentSessionLaunchBounds(record)
      if (
        bounds === null ||
        // Read now: the chat may have started again while an earlier one was being stopped.
        host.loadedSessionIds().includes(record.sessionId) ||
        structuredSessionCloseSettled(record.sessionId)
      ) {
        continue
      }
      const isLate =
        bounds !== 'unreadable' &&
        bounds.deadlineAt !== undefined &&
        bounds.deadlineAt <= Date.now()
      await host.deps.chatLimits?.end(record.sessionId, isLate ? 'time' : 'app-closed')
    }
  } catch (error) {
    console.warn('[plugin-sessions] could not stop limited chats left from an earlier run', error)
  }
}
