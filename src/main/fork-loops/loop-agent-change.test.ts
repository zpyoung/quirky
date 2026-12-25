import { afterEach, describe, expect, it } from 'vitest'
import { TESTS_PASS } from './loop-budget.test-support'
import { countsAsChange } from './loop-agent-change-store'
import {
  createChangeWorld,
  removeChangeWorlds,
  RESET,
  TO_SECOND,
  type ChangeWorld,
  type PortName
} from './loop-agent-change.test-support'

afterEach(removeChangeWorlds)

/** The one agent that may be sent a prompt, as the loop's own row sees it. */
function worksIn(world: ChangeWorld): { member: string | undefined; ptyId: string | null } {
  return {
    member: world.host.agents.working('loop-1')?.member,
    ptyId: world.row().ptyId
  }
}

describe('changing the agent of a loop', () => {
  it('starts exactly the member, ends the old agent, then hands over', async () => {
    const world = createChangeWorld()
    world.during.stop = () => {
      expect(worksIn(world)).toEqual({ member: 'main', ptyId: 'pty-0' })
      expect(world.resets()).toBe(1)
    }

    expect(await world.change()).toEqual({ kind: 'changed', note: [] })
    expect(world.launchedWith).toEqual([
      {
        agent: 'codex',
        launchOverrides: { model: 'gpt-5.5-codex', optionValues: { permissionMode: 'ask' } }
      }
    ])
    expect(worksIn(world)).toEqual({ member: 'second', ptyId: 'pty-1' })
    expect(world.live()).toEqual(['pty-1'])
    expect(world.sessions()).toEqual(['1 main released exited', '2 second active'])
    expect(world.changes()).toEqual(['rotate done'])
    expect(world.resets()).toBe(1)
    // what the person chose stays what they chose
    expect(world.row().agent).toBe('claude')
  })

  it('gives the same agent a new session for a reset', async () => {
    const world = createChangeWorld()
    await world.change(RESET)
    expect(worksIn(world)).toEqual({ member: 'main', ptyId: 'pty-1' })
    expect(world.changes()).toEqual(['reset done'])
  })

  it('keeps the old agent when the new one never gets ready, and remembers it failed', async () => {
    const world = createChangeWorld()
    world.during.ready = () => {
      const [, started] = world.terminals
      if (started) {
        started.state = 'exited'
      }
    }
    expect(await world.change()).toMatchObject({ kind: 'kept', state: 'failed' })
    expect(worksIn(world)).toEqual({ member: 'main', ptyId: 'pty-0' })
    expect(world.live()).toEqual(['pty-0'])
    expect(world.resets()).toBe(0)
    expect(world.host.agents.failedStarts('loop-1')).toMatchObject([
      { agent: 'codex', model: 'gpt-5.5-codex' }
    ])

    world.host.agents.clearFailedStarts('loop-1')
    expect(world.host.agents.failedStarts('loop-1')).toEqual([])
  })

  it('uses up a change for one that was tried, and none for one that was dropped', async () => {
    const world = createChangeWorld()
    const used = () => world.host.agents.changes('loop-1').filter(countsAsChange).length
    await world.change()
    expect(used()).toBe(1)
    world.during.launch = () => {
      throw new Error('claude is not signed in')
    }
    await world.change(RESET)
    expect(used()).toBe(2)
    world.during.launch = undefined
    world.during.ready = () => world.pauseNow()
    expect(await world.change(RESET)).toMatchObject({ state: 'abandoned' })
    expect(used()).toBe(2)
  })

  it('says why an agent could not be launched', async () => {
    const world = createChangeWorld()
    world.during.launch = () => {
      throw new Error('codex is not installed')
    }
    expect(await world.change()).toMatchObject({
      state: 'failed',
      detail: 'codex is not installed'
    })
    expect(world.sessions()).toEqual(['1 main active', '2 second failed codex is not installed'])
  })

  it('starts nothing when the work cannot be handed over', async () => {
    const world = createChangeWorld({
      handoff: { prepare: () => ({ ok: false, reason: 'no handoff' }) }
    })
    expect(await world.change()).toEqual({ kind: 'refused', reason: 'no handoff' })
    expect(world.terminals).toHaveLength(1)
    expect(world.changes()).toEqual([])
  })
})

describe('what happens while the new agent starts', () => {
  const queue = { promptSource: { kind: 'queue' as const, repeatQueue: false } }

  it.each<[string, Parameters<typeof createChangeWorld>[0], (world: ChangeWorld) => void]>([
    ['pause-or-stop', {}, (world) => world.pauseNow()],
    ['pause-or-stop', {}, ({ host }) => host.loops.updateLoop('loop-1', { pauseRequested: true })],
    [
      'settings-changed',
      {},
      ({ host, row }) =>
        host.loops.updateLoop('loop-1', { config: { ...row().config, caps: { maxIterations: 3 } } })
    ],
    [
      'goal-changed',
      {},
      ({ host, row }) => {
        const { config } = row()
        const adaptive = { ...TESTS_PASS, evidenceScope: 'queue-item' as const }
        host.loops.updateLoop('loop-1', { config: { ...config, adaptive } })
      }
    ],
    [
      'session-changed',
      {},
      ({ host }) => host.loops.updateLoop('loop-1', { paneKey: 'tab-7:a', ptyId: 'pty-7' })
    ],
    [
      'queue-changed',
      { config: queue },
      ({ host }) => {
        const [item] = host.loops.applyQueueOp('loop-1', { op: 'add', body: 'next' })
        host.loops.setQueueItemState('loop-1', item?.id ?? '', 'in-flight')
      }
    ],
    [
      'files-restored',
      {},
      ({ host }) => host.database.connection().prepare('UPDATE loops SET restore_epoch = 1').run()
    ],
    [
      'reset-limit',
      { config: { budget: { maxResets: 1 } } },
      ({ host }) => host.ledger.chargeReset('loop-1', 99)
    ],
    [
      'old-agent-in-use',
      {},
      ({ terminals: [old] }) => {
        if (old) {
          old.isInUse = true
        }
      }
    ]
  ])('drops the change for: %s', async (detail, options, meanwhile) => {
    const world = createChangeWorld(options)
    const [old] = world.terminals
    world.during.ready = () => meanwhile(world)

    expect(await world.change()).toEqual({ kind: 'kept', state: 'abandoned', detail })
    expect(old?.state).toBe('live')
    expect(world.terminals[1]?.state).toBe('exited')
    expect(world.changes()).toEqual([`rotate abandoned ${detail}`])
    // it may be tried again: nobody saw this agent fail
    expect(world.host.agents.failedStarts('loop-1')).toEqual([])
  })

  it('leaves the new tab to someone who started to use it', async () => {
    const world = createChangeWorld()
    world.during.ready = () => {
      const [, started] = world.terminals
      if (started) {
        started.isInUse = true
      }
      world.pauseNow()
    }
    await world.change()
    expect(world.live()).toEqual(['pty-0', 'pty-1'])
    expect(world.sessions()).toEqual(['1 main active', '2 second lost tab-left-open'])
  })

  it('charges no reset for a change that an edit made necessary', async () => {
    const world = createChangeWorld({ config: { budget: { maxResets: 0 } } })
    await world.change({ ...RESET, trigger: { kind: 'settings', attempts: [], signals: [] } })
    expect(world.changes()).toEqual(['reset done'])
    expect(world.resets()).toBe(0)
    expect(world.host.agents.changes('loop-1').filter(countsAsChange)).toEqual([])
  })
})

describe('a restart in the middle of a change', () => {
  type Outcome = { works: string; change: string; live: string[]; resets: number }
  const KEPT: Outcome = {
    works: 'main pty-0',
    change: 'rotate abandoned interrupted',
    live: ['pty-0'],
    resets: 0
  }
  const CHANGED: Outcome = {
    works: 'second pty-1',
    change: 'rotate done',
    live: ['pty-1'],
    resets: 1
  }
  const LOST = { ...KEPT, change: 'rotate abandoned start-interrupted' }

  const cases: [PortName, 'before' | 'after', Outcome][] = [
    ['launch', 'before', LOST],
    // the launch was never answered, so its unused tab can't be found again
    ['launch', 'after', { ...LOST, live: ['pty-0', 'pty-1'] }],
    ['ready', 'before', KEPT],
    ['ready', 'after', KEPT],
    ['stop', 'before', CHANGED],
    ['stop', 'after', CHANGED]
  ]

  function outcomeOf(world: ChangeWorld): Outcome {
    const { member, ptyId } = worksIn(world)
    return {
      works: `${member} ${ptyId}`,
      change: world.changes().join(),
      live: world.live().map(String),
      resets: world.resets()
    }
  }

  it.each(cases)('settles one that died %s: %s its effect', async (at, when, expected) => {
    const world = createChangeWorld()
    const died = world.dieAt(at, when)
    void world.change()
    await died
    world.restart()

    await world.settle()
    expect(outcomeOf(world)).toEqual(expected)
    expect(await world.settle()).toBeNull()
  })

  it.each(cases)('settles one whose recovery died too, first at %s: %s', async (at, when, want) => {
    const world = createChangeWorld()
    const died = world.dieAt(at, when)
    void world.change()
    await died
    world.restart()
    for (const [port, moment] of [
      ['stop', 'before'],
      ['stop', 'after'],
      ['close', 'before'],
      ['close', 'after']
    ] as const) {
      const again = world.dieAt(port, moment)
      await Promise.race([again, world.settle()])
      world.restart()
    }
    await world.settle()
    expect(outcomeOf(world)).toEqual(want)
  })

  it('stores nothing after Quirky was told to close', async () => {
    for (const at of ['launch', 'ready', 'stop'] as const) {
      const world = createChangeWorld()
      let before: string[] = []
      world.during[at] = () => {
        before = world.changes()
        world.closeQuirky()
      }
      expect(await world.change()).toEqual({ kind: 'closing' })
      expect(world.changes()).toEqual(before)
      world.restart()
      world.during[at] = undefined
      await world.settle()
      expect(outcomeOf(world)).toMatchObject({
        works: at === 'stop' ? 'second pty-1' : 'main pty-0'
      })
    }
  })

  it('asks before it ends an old agent that someone went back to meanwhile', async () => {
    const world = createChangeWorld()
    const died = world.dieAt('stop', 'before')
    void world.change()
    await died
    world.restart()
    const [old] = world.terminals
    if (old) {
      old.isInUse = true
    }
    expect(await world.settle()).toEqual({ kind: 'blocked', detail: 'agent-did-not-stop' })
    expect(world.live()).toEqual(['pty-0', 'pty-1'])

    // the pause named the agent, so resuming the loop is the answer
    world.host.agents.confirmStopped('loop-1')
    expect(await world.settle()).toMatchObject({ kind: 'changed' })
    expect(world.live()).toEqual(['pty-1'])
  })

  it('leaves the loop without a terminal when the chosen agent is gone too', async () => {
    const world = createChangeWorld()
    const died = world.dieAt('stop', 'after')
    void world.change()
    await died
    world.restart()
    const [, started] = world.terminals
    if (started) {
      started.state = 'exited'
    }
    expect(await world.settle()).toMatchObject({ kind: 'changed' })
    expect(worksIn(world)).toEqual({ member: 'second', ptyId: null })

    // the next iteration starts that member again, as a session of its own
    world.host.loops.updateLoop('loop-1', { tabId: 'tab-2', paneKey: 'tab-2:a', ptyId: 'pty-2' })
    expect(world.sessions()).toEqual([
      '1 main released exited',
      '2 second released relaunched',
      '3 second active'
    ])
  })
})

describe('an old agent that cannot be seen to stop', () => {
  async function blockedWorld(state: 'live' | 'lost'): Promise<ChangeWorld> {
    const world = createChangeWorld()
    world.during.stop = () => {
      const [old] = world.terminals
      if (old) {
        old.refusesClose = true
        old.state = state
      }
    }
    expect(await world.change()).toEqual({ kind: 'blocked', detail: 'agent-did-not-stop' })
    world.during.stop = undefined
    return world
  }

  it('keeps every prompt back, also after a restart, until it is settled', async () => {
    const world = await blockedWorld('lost')
    expect(worksIn(world)).toEqual({ member: 'main', ptyId: 'pty-0' })
    world.restart()
    // nobody has confirmed anything yet
    expect(await world.settle()).toMatchObject({ kind: 'blocked' })
    expect(world.changes()).toEqual(['rotate blocked agent-did-not-stop'])
  })

  it("takes a person's word when the host has lost track of it", async () => {
    const world = await blockedWorld('lost')
    world.host.agents.confirmStopped('loop-1')
    world.restart()
    expect(await world.settle()).toMatchObject({ kind: 'changed' })
    expect(world.sessions()).toEqual(['1 main released confirmed-by-person', '2 second active'])
    expect(world.resets()).toBe(1)
  })

  it("does not take a person's word against a process that is seen running", async () => {
    const world = await blockedWorld('live')
    world.host.agents.confirmStopped('loop-1')
    expect(await world.settle()).toMatchObject({ kind: 'blocked' })

    // the tab was unpinned, but that needs no second confirmation
    const [old] = world.terminals
    if (old) {
      old.refusesClose = false
    }
    expect(await world.settle()).toMatchObject({ kind: 'changed' })
    expect(world.sessions()[0]).toBe('1 main released exited')
  })

  it('forgets a confirmation once the process was seen again', async () => {
    const world = await blockedWorld('live')
    world.host.agents.confirmStopped('loop-1')
    await world.settle()
    const [old] = world.terminals
    if (old) {
      old.state = 'lost'
    }
    expect(await world.settle()).toMatchObject({ kind: 'blocked' })
  })

  it('goes back to the old agent when the loop is stopped instead', async () => {
    const world = await blockedWorld('live')
    await world.abandon()
    expect(world.live()).toEqual(['pty-0'])
    expect(world.sessions()).toEqual(['1 main active', '2 second released loop-stopped'])
    expect(world.changes()).toEqual(['rotate abandoned loop-stopped'])
  })
})

describe('a loop that an older build ran in between', () => {
  /** An older build starts the loop's own agent again and knows nothing of sessions. */
  function relaunchedByOlderBuild(world: ChangeWorld): void {
    const [old] = world.terminals
    if (old) {
      old.state = 'exited'
    }
    world.terminals.push({
      tabId: 'tab-7',
      paneKey: 'tab-7:a',
      ptyId: 'pty-7',
      agent: 'claude',
      state: 'live'
    })
    world.host.database
      .connection()
      .prepare("UPDATE loops SET tab_id = 'tab-7', pane_key = 'tab-7:a', pty_id = 'pty-7'")
      .run()
  }

  it('ends the agent that build started, not the one it replaced', async () => {
    const world = createChangeWorld()
    relaunchedByOlderBuild(world)
    expect(await world.settle()).toBeNull()
    expect(await world.change()).toMatchObject({ kind: 'changed' })
    expect(world.live()).toEqual(['pty-2'])
  })

  it('knows its own agent works again after a rotation', async () => {
    const world = createChangeWorld()
    await world.change()
    relaunchedByOlderBuild(world)
    await world.settle()
    expect(worksIn(world)).toEqual({ member: 'main', ptyId: 'pty-7' })
    expect(world.sessions().at(-1)).toBe('3 main active')
  })

  it.each(['before', 'after'] as const)(
    'drops a stuck change, also when Quirky dies %s closing its agent',
    async (when) => {
      const world = createChangeWorld()
      const [old] = world.terminals
      if (old) {
        old.refusesClose = true
      }
      expect(await world.change()).toMatchObject({ kind: 'blocked' })
      relaunchedByOlderBuild(world)
      const died = world.dieAt('close', when)
      void world.settle()
      await died
      world.restart()

      expect(await world.settle()).toMatchObject({ kind: 'kept', detail: 'session-changed' })
      expect(worksIn(world)).toEqual({ member: 'main', ptyId: 'pty-7' })
      expect(world.live()).toEqual(['pty-7'])
      expect(await world.settle()).toBeNull()
    }
  )
})

describe('one change at a time', () => {
  it('refuses a second change, and another terminal while the old agent is ended', async () => {
    const world = createChangeWorld()
    world.during.stop = () => {
      expect(() =>
        world.host.agents.begin(
          'loop-1',
          { ...world.host.changer.basisOf(world.row()), ...TO_SECOND, toMember: 'second' },
          { agent: 'codex', model: null, effort: null, permission: null, argsDigest: null }
        )
      ).toThrow()
      expect(() =>
        world.host.loops.updateLoop('loop-1', { paneKey: 'tab-9:a', ptyId: 'pty-9' })
      ).toThrow('changing its agent')
    }
    expect(await world.change()).toMatchObject({ kind: 'changed' })
  })
})
