import type { AdaptiveLoopOperations } from './adaptive-loop-operations'
import type { AdaptiveLoopSource } from './adaptive-loop-lookup'
import type { LoopDriverRuntime } from './loop-driver-types'
import { assertNotOwnAgent } from './loop-limit-guard'
import type { LoopOwnerDecisions } from './loop-owner-decisions'
import type { LoopRaces } from './loop-races'
import type { LoopService } from './loop-service'

/** Takes a person's answer to what a loop asked, and refuses the loop's own agents. */
export function createLoopDecisionOperations({
  service,
  store,
  ownerDecisions,
  races,
  runtime
}: {
  service: Pick<LoopService, 'get' | 'refresh'>
  store: AdaptiveLoopSource['store']
  ownerDecisions: Pick<LoopOwnerDecisions, 'decide'>
  races: Pick<LoopRaces, 'panesOf'>
  runtime: LoopDriverRuntime
}): Pick<AdaptiveLoopOperations, 'decide'> {
  return {
    decide: async (params, caller) => {
      // opens the store and settles what an earlier process left behind
      service.get(params.loopId)
      const loop = store.getLoop(params.loopId)
      if (loop) {
        assertNotOwnAgent({ loop, caller, raceWorkers: races.panesOf(loop.id), runtime })
      }
      await ownerDecisions.decide(params, caller)
      return service.refresh(params.loopId)
    }
  }
}
