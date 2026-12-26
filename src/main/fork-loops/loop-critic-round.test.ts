import { afterEach, describe, expect, it } from 'vitest'
import { removeChangeWorlds } from './loop-agent-change.test-support'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { createCriticRound, CRITIC } from './loop-critic-round.test-support'

afterEach(removeChangeWorlds)

describe("a round of the loop's critic", () => {
  it('files a review of the last finished work, and holds that version back', async () => {
    const { world, asked, run, verdict } = createCriticRound()
    world.work()
    expect(verdict()).toEqual({ kind: 'review' })
    expect(await run()).toEqual({ input: 'tree:1', isFiled: true })
    expect(asked[0]).toMatchObject({ iteration: { n: 1 }, critic: CRITIC, objectiveRevision: 1 })
    expect(verdict()).toEqual({ kind: 'objected', open: 1 })
    expect(world.standings.promptLines(world.row()).join('\n')).toContain('It divides by zero.')
    // another version needs a review of its own
    expect(verdict('tree:2')).toEqual({ kind: 'review' })
  })

  it('says nothing more to the agent once a person took the critic off the plan', async () => {
    const { world, run } = createCriticRound()
    world.work()
    await run()
    const { config } = world.row()
    const { critic: _critic, ...agents } = config.agents ?? TWO_AGENTS
    world.host.loops.updateLoop('loop-1', { config: { ...config, agents } })
    expect(world.standings.openFindings(world.row())).toEqual([])
    expect(world.standings.promptLines(world.row())).toEqual([])
  })

  it('takes nothing from a review whose files moved', async () => {
    const { world, run, verdict } = createCriticRound()
    world.work()
    expect(await run({ after: 'tree:2' })).toEqual({ input: 'tree:2', isFiled: true })
    expect(verdict('tree:2')).toEqual({ kind: 'review' })
    expect(world.reviews.findings('loop-1')).toEqual([])
  })

  it('files nothing when it was cut short or files were restored meanwhile', async () => {
    const { world, abort, run, during } = createCriticRound()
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

  it("doesn't count a finding as closed by an iteration whose files were replaced first", async () => {
    const { world, run } = createCriticRound()
    world.work()
    await run()
    const reviewedAt = world.reviews.reviews('loop-1')[0]?.at ?? 0
    world.reviews.file(
      'loop-1',
      {
        scope: 'loop',
        objectiveRevision: 1,
        iteration: { n: 1, attempt: 0 },
        builderSession: 1,
        input: 'tree:2',
        subject: 'another digest',
        artifacts: [{ id: 'diff', kind: 'diff', text: 'count ? mean : 0', unavailable: null }],
        critic: { agent: 'claude', model: 'opus', reportedModel: null },
        outcome: {
          answer: {
            objections: [],
            earlier: [
              { finding: 'r1-1', state: 'fixed', artifact: 'diff', quote: 'count ? mean : 0' }
            ]
          }
        }
      },
      { inputAfter: 'tree:2', restoreEpoch: world.row().restoreEpoch }
    )
    const closing = (replacedAt: number | null) => [
      ...world.standings.closingIterations(world.row(), () => replacedAt)
    ]
    expect(closing(null)).toEqual([1])
    expect(closing(reviewedAt - 1)).toEqual([])
  })

  it('has nothing to review before any work', async () => {
    const { asked, run } = createCriticRound()
    expect(await run()).toBeNull()
    expect(asked).toEqual([])
  })
})
