import { z } from 'zod'
import { describeUnconfirmedAgentStop } from '../../shared/pty-liveness-verdict'
import { parsePaneKey } from '../../shared/stable-pane-id'
import {
  isAsleep,
  launchedTerminal,
  readFreshTerminals,
  readTerminals,
  safeTitle,
  type SessionTerminal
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

function stillAsleep(terminal?: SessionTerminal): Error {
  const where = terminal
    ? `the terminal "${safeTitle(terminal.paneTitle ?? terminal.title, terminal.agentIdentity ?? null)}"`
    : 'a terminal'
  return new Error(
    `The agent is asleep in ${where}, which Quirky could not close. Close that terminal, then try again.`
  )
}

/** Closes the terminal of a launched session. Throws unless its agent is gone for good. */
export async function stopTerminal(
  host: PluginSessionRuntime,
  session: SessionAddress,
  workspaceId: string
): Promise<void> {
  const asleep = () => isAsleep(host, session, workspaceId)
  const wasAsleep = asleep()
  let match =
    launchedTerminal(host, session, await readTerminals(host)) ??
    // absent only counts from a fresh process listing; this throws without one.
    launchedTerminal(host, session, await readFreshTerminals(host))
  if (!match && (wasAsleep || asleep())) {
    // a restart gives a sleeping pane a new handle, and a wake can finish while the listing is read.
    const listed = await readTerminals(host)
    const leafId = parsePaneKey(session.paneKey ?? '')?.leafId
    match =
      launchedTerminal(host, session, listed) ??
      listed.find((t) => leafId !== undefined && t.leafId === leafId)
  }
  if (!match) {
    if (asleep()) {
      throw stillAsleep()
    }
    return
  }
  const response = await host.call('terminal.close', { terminal: match.handle })
  if (!response.ok) {
    throw !match.ptyId && asleep() ? stillAsleep(match) : new Error(response.message)
  }
  const close = terminalCloseReceipt.safeParse(response.result).data?.close
  if (close?.ptyKilled) {
    return
  }
  // a close also answers when the tab is gone but its process could not be ended.
  const closed = { ...session, handle: match.handle }
  if (launchedTerminal(host, closed, await readFreshTerminals(host))) {
    throw new Error(describeUnconfirmedAgentStop(close ?? {}))
  }
  if (asleep()) {
    throw stillAsleep(match)
  }
}
