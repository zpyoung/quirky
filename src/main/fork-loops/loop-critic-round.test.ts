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

  it('has nothing to review before any work', async () => {
    const { asked, run } = createCriticRound()
    expect(await run()).toBeNull()
    expect(asked).toEqual([])
  })
})
