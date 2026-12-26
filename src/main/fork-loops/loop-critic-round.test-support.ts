import type { LoopCritic } from '../../shared/fork-loops/loop-agent-plan'
import { createPlanWorld } from './loop-agent-standing.test-support'
import type { LoopCriticReviewArgs } from './loop-critic'
import { LoopCriticRound } from './loop-critic-round'
import type { LoopCriticReply } from './loop-critic-store'

export const CRITIC: LoopCritic = {
  agent: 'claude',
  model: 'opus',
  artifacts: [{ id: 'diff', kind: 'diff' }],
  maxRounds: 2
}

/** A loop with a critic that always has the same objection. No test starts a model. */
export function createCriticRound() {
  const world = createPlanWorld({ plan: { exploration: 'keep-going', pool: [], critic: CRITIC } })
  const { loops } = world.host
  const abort = new AbortController()
  const asked: LoopCriticReviewArgs[] = []
  let whileReviewing = (): void => undefined
  const round = new LoopCriticRound({
    loops,
    reviews: world.reviews,
    reviewer: {
      review: async (args): Promise<LoopCriticReply> => {
        asked.push(args)
        whileReviewing()
        return {
          scope: args.scope,
          objectiveRevision: args.objectiveRevision,
          iteration: { n: args.iteration.n, attempt: args.iteration.attempt },
          builderSession: 1,
          input: args.input,
          subject: 'digest',
          artifacts: [{ id: 'diff', kind: 'diff', text: 'total / count', unavailable: null }],
          critic: { agent: 'claude', model: 'opus', reportedModel: null },
          outcome: {
            answer: {
              objections: [
                {
                  claim: 'It divides by zero.',
                  requirement: 'an empty list has a mean of 0',
                  artifact: 'diff',
                  quote: 'total / count'
                }
              ]
            }
          }
        }
      }
    }
  })
  const run = (over: { input?: string; scope?: string; after?: string } = {}) =>
    round.run({
      loop: world.row(),
      scope: over.scope ?? 'loop',
      reason: 'verify',
      input: over.input ?? 'tree:1',
      targets: null,
      signal: abort.signal,
      readInput: async () => over.after ?? 'tree:1'
    })
  return {
    world,
    abort,
    asked,
    run,
    during: (act: () => void) => {
      whileReviewing = act
    },
    verdict: (input = 'tree:1') => world.standings.gate(world.row(), input)?.critic
  }
}
