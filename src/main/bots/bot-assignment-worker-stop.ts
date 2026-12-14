import { z } from 'zod'
import type { BotWorkerProbe, BotWorkerStopOutcome } from '../../shared/bots/bot-worker-control'
import { runAsBotSession } from '../avatar/avatar-gate-bots'
import { isLocalAvatarHost, type AvatarRpcPort } from '../avatar/avatar-rpc-port'
import type { BotAssignmentWorkerControl } from './bot-assignments'
import type { BotAssignmentWorkerLink } from './bot-assignment-store'

const claimSchema = z.union([
  z.object({ claim: z.string(), ptyId: z.string().nullable() }),
  z.object({ refused: z.string() })
])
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

function isMissingMethod(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return /method_not_found|unknown method|not a method/i.test(text)
}

/**
 * Claims, reads and stops assignment workers through `agent.workerClaim`, `agent.workerState` and
 * `agent.workerStop` on the host that runs them, here or paired. Each call goes as the bot session
 * that launched the worker, the only caller that host lets claim it; a paired host sees just this
 * desktop, so the claim there also presents the proof that host bound the launch to. A host too
 * old to bind launches or to have the methods proves nothing: its workers read as unverifiable
 * and are never stopped, and no claim is asked of it on this desktop's word alone.
 */
export function assignmentWorkerControl(rpc: AvatarRpcPort): BotAssignmentWorkerControl {
  const asLauncher = <T>(link: BotAssignmentWorkerLink, call: () => Promise<T>): Promise<T> =>
    link.launcherSessionId === null ? call() : runAsBotSession(link.launcherSessionId, call)
  const owner = (link: BotAssignmentWorkerLink) => ({
    assignmentId: link.assignmentId,
    attempt: link.attempt
  })
  return {
    claim: async (link) => {
      if (!isLocalAvatarHost(link.hostId) && link.launchProof === null) {
        return { refused: 'launch-unbound' }
      }
      try {
        return claimSchema.parse(
          await asLauncher(link, () =>
            rpc.call(link.hostId, 'agent.workerClaim', {
              ...owner(link),
              ...(link.launchProof === null ? {} : { launchProof: link.launchProof }),
              worker:
                link.kind === 'structured' && link.sessionId !== null
                  ? { kind: 'structured', sessionId: link.sessionId }
                  : { kind: 'terminal', launchHandle: link.launchHandle ?? '' }
            })
          )
        )
      } catch (error) {
        return { refused: isMissingMethod(error) ? 'host-too-old' : 'host-unreachable' }
      }
    },
    probe: async (link): Promise<BotWorkerProbe> => {
      try {
        return probeSchema.parse(
          await asLauncher(link, () =>
            rpc.call(link.hostId, 'agent.workerState', { ...owner(link), claim: link.claimToken })
          )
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
          await asLauncher(link, () =>
            rpc.call(link.hostId, 'agent.workerStop', { ...owner(link), claim: link.claimToken })
          )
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
