import { afterEach, describe, expect, it } from 'vitest'
import type { LoopCritic } from '../../shared/fork-loops/loop-agent-plan'
import { removeChangeWorlds } from './loop-agent-change.test-support'
import { createPlanWorld } from './loop-agent-standing.test-support'
import type { LoopCriticReviewArgs } from './loop-critic'
import { LoopCriticRound } from './loop-critic-round'
import type { LoopCriticReply } from './loop-critic-store'

afterEach(removeChangeWorlds)

const CRITIC: LoopCritic = {
  agent: 'claude',
  model: 'opus',
  artifacts: [{ id: 'diff', kind: 'diff' }],
  maxRounds: 2
}

function createRound() {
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

describe("a round of the loop's critic", () => {
  it('files a review of the last finished work, and holds that version back', async () => {
    const { world, asked, run, verdict } = createRound()
    world.work()
    expect(verdict()).toEqual({ kind: 'review' })
    expect(await run()).toEqual({ input: 'tree:1', isFiled: true })
    expect(asked[0]).toMatchObject({ iteration: { n: 1 }, critic: CRITIC, objectiveRevision: 1 })
    expect(verdict()).toEqual({ kind: 'objected', open: 1 })
    expect(world.standings.promptLines(world.row()).join('\n')).toContain('It divides by zero.')
    // another version needs a review of its own
    expect(verdict('tree:2')).toEqual({ kind: 'review' })
  })

  it('takes nothing from a review whose files moved', async () => {
    const { world, run, verdict } = createRound()
    world.work()
    expect(await run({ after: 'tree:2' })).toEqual({ input: 'tree:2', isFiled: true })
    expect(verdict('tree:2')).toEqual({ kind: 'review' })
    expect(world.reviews.findings('loop-1')).toEqual([])
  })

  it('files nothing when it was cut short or files were restored meanwhile', async () => {
    const { world, abort, run, during } = createRound()
    const { database } = world.host
    world.work()
    during(() => {
      database.connection().prepare('UPDATE loops SET restore_epoch = restore_epoch + 1').run()
    })
    expect(await run()).toEqual({ input: 'tree:1', isFiled: false })
    during(() => abort.abort())
    expect(await run()).toBeNull()
    expect(world.reviews.reviews('loop-1')).toEqual([])
  })

  it('has nothing to review before any work', async () => {
    const { asked, run } = createRound()
    expect(await run()).toBeNull()
    expect(asked).toEqual([])
  })
})
