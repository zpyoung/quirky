import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LoopAgentMemberView } from '../../shared/fork-loops/loop-agent-report'
import { removeChangeWorlds, TO_SECOND } from './loop-agent-change.test-support'
import { LoopAgentReports } from './loop-agent-reporting'
import { createPlanWorld, TWO_MEMBERS } from './loop-agent-standing.test-support'

afterEach(removeChangeWorlds)

function reporting(options: Parameters<typeof createPlanWorld>[0] = {}) {
  const world = createPlanWorld(options)
  const { loops, agents } = world.host
  const { attempts, reviews, standings } = world
  const members = vi.fn(async (): Promise<LoopAgentMemberView[]> => world.state.members)
  const changed = vi.fn((_loopId: string) => undefined)
  const reports = new LoopAgentReports({
    loops,
    agents,
    attempts,
    reviews,
    standings,
    members,
    changed
  })
  return {
    ...world,
    members,
    changed,
    reports,
    summary: () => reports.summary(world.row()),
    report: () => reports.report(world.row()),
    workTimes: (count: number, ...turn: Parameters<typeof world.work>) => {
      for (let turnNumber = 0; turnNumber < count; turnNumber += 1) {
        world.work(...turn)
      }
    }
  }
}

describe('who works on a loop', () => {
  it('is its own agent until another one has taken over', async () => {
    const h = reporting()
    expect(h.summary()?.builder).toEqual({
      member: 'main',
      agent: 'claude',
      model: null,
      isMain: true,
      sinceIteration: null
    })
    h.workTimes(2)
    expect(h.summary()?.builder.sinceIteration).toBe(1)

    expect((await h.change(TO_SECOND)).kind).toBe('changed')
    expect(h.summary()).toMatchObject({
      builder: { member: 'second', agent: 'codex', isMain: false, sinceIteration: null },
      changesUsed: 1,
      changing: null,
      lastChange: { step: 'rotate', from: 'main', to: 'second' }
    })
    h.workTimes(2)
    expect(h.summary()?.builder.sinceIteration).toBe(3)
  })

  it('says whom an unfinished change waits for, and promises nothing meanwhile', () => {
    const h = reporting()
    const { agents, loops } = h.host
    const change = agents.begin(
      'loop-1',
      { ...h.standings.basisOf(h.row()), ...TO_SECOND, toMember: 'second' },
      { agent: 'codex', model: null, effort: null, permission: 'ask', argsDigest: null }
    )
    const waiting = () => h.summary()?.changing?.waitingFor
    expect(waiting()).toBe('start')
    loops.updateLoop('loop-1', { state: 'needs-you' })
    expect(waiting()).toBe('person')
    agents.launched('loop-1', change, { tabId: 't', paneKey: 't:l', ptyId: 'p' })
    agents.releasing('loop-1', change)
    expect(waiting()).toBe('old-agent')
    expect(h.summary()?.next).toBeNull()
  })

  it('has nothing to say about a loop that only uses its own agent', async () => {
    const h = reporting()
    h.host.loops.updateLoop('loop-1', { config: { ...h.row().config, agents: undefined } })
    expect(h.summary()).toBeUndefined()
    await expect(h.report()).rejects.toMatchObject({ code: 'loop_config_unsupported' })
  })
})

describe('what comes next', () => {
  it('names another agent only once the host has said that it may work', async () => {
    const h = reporting({ plan: { exploration: 'keep-going', rotateEvery: 3 } })
    h.work()
    expect(h.summary()?.next).toBeNull()
    await vi.waitFor(() => expect(h.changed).toHaveBeenCalledWith('loop-1'))
    expect(h.summary()?.next).toEqual({
      kind: 'scheduled',
      step: 'rotate',
      to: 'second',
      afterIterations: 2
    })
    expect(h.members).toHaveBeenCalledTimes(1)
  })

  it('asks the host again after an edit, and whenever a person looks', async () => {
    const h = reporting({ plan: { exploration: 'keep-going', rotateEvery: 3 } })
    await h.report()
    h.state.members = TWO_MEMBERS.map((member) =>
      member.id === 'second'
        ? { ...member, eligibility: { eligible: false, reasons: ['turned-off'] } }
        : member
    )
    expect((await h.report()).summary.next).toMatchObject({
      kind: 'pause',
      detail: 'no-eligible-agent'
    })
    const { config } = h.row()
    h.host.loops.updateLoop('loop-1', { config: { ...config, caps: { maxIterations: 50 } } })
    expect(h.summary()?.next).toBeNull()
  })

  it('hears within an iteration that another agent can take over again', async () => {
    const h = reporting({ plan: { exploration: 'keep-going', rotateEvery: 3 } })
    h.state.members = TWO_MEMBERS.map((member) =>
      member.id === 'second'
        ? { ...member, eligibility: { eligible: false, reasons: ['usage-limit'] } }
        : member
    )
    await h.report()
    h.state.members = TWO_MEMBERS
    h.work()
    // the last answer stands until the host has given a new one
    expect(h.summary()?.next).toMatchObject({ detail: 'no-eligible-agent' })
    await vi.waitFor(() =>
      expect(h.summary()?.next).toMatchObject({ kind: 'scheduled', to: 'second' })
    )
    expect(h.members).toHaveBeenCalledTimes(2)
  })

  it('needs no answer from the host for a step of the agent that works', () => {
    const h = reporting()
    expect(h.summary()?.next).toMatchObject({ kind: 'if-stalled', to: 'main' })
    expect(h.members).not.toHaveBeenCalled()
  })
})

describe('what a change came to', () => {
  const outcomes = async (h: ReturnType<typeof reporting>) =>
    (await h.report()).changes.map(({ outcome }) => outcome)

  it('is judged by the attempts between it and the next one', async () => {
    const h = reporting()
    h.work()
    await h.change(TO_SECOND)
    expect(await outcomes(h)).toEqual(['none-yet'])
    h.workTimes(3)
    expect(await outcomes(h)).toEqual(['no-improvement'])
    await h.change({ ...TO_SECOND, step: 'reset' })
    h.work({ disposition: 'advanced' })
    expect(await outcomes(h)).toEqual(['no-improvement', 'improved'])
  })

  it('stays open for a change that did not happen', async () => {
    const h = reporting()
    h.host.agents.record(
      'loop-1',
      { ...h.standings.basisOf(h.row()), ...TO_SECOND, toMember: 'second' },
      'skipped'
    )
    h.work({ disposition: 'advanced' })
    expect((await h.report()).changes).toMatchObject([{ state: 'skipped', outcome: null }])
  })

  it('is not measured once the attempts that would show it are no longer listed', async () => {
    const h = reporting()
    await h.change(TO_SECOND)
    h.workTimes(3)
    vi.spyOn(h.attempts, 'list').mockImplementation(() => ({ attempts: [], omitted: 400 }))
    expect(await outcomes(h)).toEqual(['not-measured'])
  })
})
