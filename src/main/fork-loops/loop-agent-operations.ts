import type { AdaptiveLoopOperations } from './adaptive-loop-operations'
import { requireAdaptiveLoop, type AdaptiveLoopSource } from './adaptive-loop-lookup'
import type { LoopAgentServices } from './loop-agent-services'
import type { StoredLoop } from './loop-database'
import type { LoopDriverRuntime } from './loop-driver-types'
import { assertNotOwnAgent } from './loop-limit-guard'
import type { LoopRaces } from './loop-races'

/** What a person can see of a loop's agents, and what they can overrule. */
export function createLoopAgentOperations(
  deps: AdaptiveLoopSource & {
    service: { refresh(loopId: string): unknown }
    agentServices: {
      reports: Pick<LoopAgentServices['reports'], 'report'>
      reviews: Pick<LoopAgentServices['reviews'], 'dismiss'>
    }
    races: Pick<LoopRaces, 'panesOf'>
    runtime: LoopDriverRuntime
  }
): Pick<AdaptiveLoopOperations, 'agents' | 'dismissFinding'> {
  const { service, agentServices, races, runtime } = deps
  const adaptiveLoop = (loopId: string): StoredLoop =>
    requireAdaptiveLoop(deps, loopId, 'Only an adaptive loop can use other agents')
  const report = (loopId: string) => agentServices.reports.report(adaptiveLoop(loopId))
  return {
    agents: report,

    dismissFinding: async ({ loopId, findingId, reason }, caller) => {
      const loop = adaptiveLoop(loopId)
      assertNotOwnAgent({ loop, caller, raceWorkers: races.panesOf(loopId), runtime })
      agentServices.reviews.dismiss(loopId, findingId, reason)
      service.refresh(loopId)
      return report(loopId)
    }
  }
}
