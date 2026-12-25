import { z } from 'zod'
import { describeUnconfirmedAgentStop } from '../../shared/pty-liveness-verdict'
import {
  isAsleep,
  launchedTerminal,
  readFreshTerminals,
  readTerminals
} from './plugin-session-inventory'
import type { SessionAddress } from './plugin-session-launches'
import type { PluginSessionRuntime } from './plugin-session-runtime'

const terminalCloseReceipt = z.object({
  close: z.object({
    ptyKilled: z.boolean(),
    ptyStopVerdict: z.enum(['live', 'unverifiable']).optional(),
    ptyStopReason: z.string().optional()
  })
})

/** Closes the terminal of a launched session. Throws unless its agent is gone for good. */
export async function stopTerminal(
  host: PluginSessionRuntime,
  session: SessionAddress,
  workspaceId: string
): Promise<void> {
  // absent only counts from a fresh process listing; this throws without one.
  const running = async () => launchedTerminal(host, session, await readFreshTerminals(host))
  const match = launchedTerminal(host, session, await readTerminals(host)) ?? (await running())
  if (match) {
    const response = await host.call('terminal.close', { terminal: match.handle })
    if (!response.ok) {
      throw new Error(response.message)
    }
    const close = terminalCloseReceipt.safeParse(response.result).data?.close
    // a close also answers when the tab is gone but its process could not be ended.
    if (!close?.ptyKilled && (await running())) {
      throw new Error(describeUnconfirmedAgentStop(close ?? {}))
    }
  } else if (isAsleep(host, session, workspaceId)) {
    // nothing was closed, so its pane would still resume it.
    throw new Error(
      'The agent is asleep in a terminal that Quirky could not close. Close that terminal, then try again.'
    )
  }
}
