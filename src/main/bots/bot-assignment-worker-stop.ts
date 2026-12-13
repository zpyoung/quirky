import { z } from 'zod'
import type {
  BotWorkerIdentity,
  BotWorkerProbe,
  BotWorkerStopOutcome
} from '../../shared/bots/bot-worker-control'
import type { AvatarRpcPort } from '../avatar/avatar-rpc-port'
import type { BotAssignmentWorkerControl } from './bot-assignments'
import type { BotAssignmentWorkerLink } from './bot-assignment-store'

const probeSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('live'), ptyId: z.string().nullable() }),
  z.object({ state: z.literal('exited'), reason: z.string() }),
  z.object({ state: z.literal('unverifiable'), reason: z.string() })
])
const stopSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('stopped') }),
  z.object({ state: z.literal('exited'), reason: z.string() }),
  z.object({ state: z.literal('refused'), reason: z.string() })
])

export function workerIdentity(link: BotAssignmentWorkerLink): BotWorkerIdentity {
  return link.kind === 'structured' && link.sessionId !== null
    ? { kind: 'structured', sessionId: link.sessionId }
    : {
        kind: 'terminal',
        paneKey: link.paneKey,
        worktreeId: link.worktreeId,
        launchHandle: link.launchHandle,
        ptyId: link.ptyId
      }
}

function isMissingMethod(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return /method_not_found|unknown method|not a method/i.test(text)
}

/**
 * Reads and stops assignment workers on the host that runs them, here or paired, through
 * `agent.workerState` and `agent.workerStop`. A host too old to have them proves nothing, so its
 * workers read as unverifiable and a stop is refused; you stop those yourself.
 */
export function assignmentWorkerControl(rpc: AvatarRpcPort): BotAssignmentWorkerControl {
  return {
    probe: async (link): Promise<BotWorkerProbe> => {
      try {
        return probeSchema.parse(
          await rpc.call(link.hostId, 'agent.workerState', workerIdentity(link))
        )
      } catch (error) {
        return {
          state: 'unverifiable',
          reason: isMissingMethod(error) ? 'host-too-old' : 'host-unreachable'
        }
      }
    },
    stop: async (link): Promise<BotWorkerStopOutcome> => {
      try {
        return stopSchema.parse(
          await rpc.call(link.hostId, 'agent.workerStop', workerIdentity(link))
        )
      } catch (error) {
        if (isMissingMethod(error)) {
          return { state: 'refused', reason: 'host-too-old' }
        }
        throw error
      }
    }
  }
}
