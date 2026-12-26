import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RaceApproach } from '../../shared/fork-loops/loop-race-config'
import type { RuntimeTerminalWait } from '../../shared/runtime-terminal-contracts'
import type { LoopInsert } from './loop-database'
import type { AgentHostSources } from './loop-agent-host-facts'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'
import { createRaceTerminals, type RaceTerminalRuntime } from './loop-race-terminals'

afterEach(closeHarnessDatabases)

const MINUTE = 60_000
const claude: RaceApproach = { agent: 'claude', model: 'opus', effort: null, hint: null }
const codex: RaceApproach = { agent: 'codex', model: null, effort: null, hint: null }

function world(
  options: {
    loop?: Partial<LoopInsert>
    maxCostUsd?: number
    sources?: Partial<AgentHostSources>
  } = {}
) {
  const h = createHarness({
    loop: options.loop,
    ...(options.maxCostUsd === undefined
      ? {}
      : { config: { caps: { maxCostUsd: options.maxCostUsd } } })
  })
  /** What the host's own list of processes names in the worker's worktree. */
  const running: { handle: string; ptyId: string }[] = []
  const runtime = {
    ...h.runtime,
    waitForTerminal: async (handle: string): Promise<RuntimeTerminalWait> => ({
      handle,
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    }),
    closeTerminalsForWorktree: vi.fn(async () => ({
      closed: 1,
      stopped: 1,
      retiredSurfaces: true as const
    })),
    listTerminals: vi.fn(async (): Promise<{ terminals: typeof running }> => ({
      terminals: running
    }))
  } satisfies RaceTerminalRuntime
  const sessions = createRaceTerminals({
    ...h.deps,
    runtime,
    hostSources: {
      detectInstalled: async () => ['claude', 'codex', 'gemini'],
      settings: () => ({}),
      readUsageLimit: () => null,
      acceptsOpenCodeModel: async () => false,
      ...options.sources
    },
    now: () => h.state.clock
  })
  const { signal } = new AbortController()
  const asked: boolean[] = []
  const open = (approach = claude, by = signal) =>
    sessions.open({
      loop: h.row(),
      approach,
      worktreeId: 'repo::/w1',
      title: 'Fix tests: worker 1',
      env: { NO_PUSH: 'yes' },
      signal: by,
      onAsking: (isAsking) => asked.push(isAsking)
    })
  return { h, runtime, running, sessions, open, signal, asked }
}

describe('the agent of a race worker', () => {
  it('starts in the worktree of the worker, with its environment and no window', async () => {
    const { runtime, open } = world()
    const session = await open()
    expect(runtime.createTerminal).toHaveBeenCalledWith('id:repo::/w1', {
      startupAgent: 'claude',
      title: 'Fix tests: worker 1',
      accountEnv: { NO_PUSH: 'yes' },
      launchPreferences: { model: 'opus', optionValues: { permissionMode: 'full-access' } }
    })
    expect(runtime.launchAgentTerminal).not.toHaveBeenCalled()
    expect(session.binding).toEqual({
      agent: 'claude',
      model: 'opus',
      effort: null,
      worktreeId: 'repo::/w1',
      paneKey: 'tab-1:leaf-1',
      ptyId: 'pty-1',
      sessionId: null
    })
  })

  it("never may do more than the loop's own agent", async () => {
    const asking = { launchOverrides: { optionValues: { permissionMode: 'ask' } } }
    const { runtime, sessions, open, h } = world({ loop: asking })
    await open()
    expect(runtime.createTerminal.mock.calls[0]?.[1]).toMatchObject({
      launchPreferences: { optionValues: { permissionMode: 'ask' } }
    })
    expect(await sessions.refusal(h.row(), codex)).toMatch(/more permissions/)
    await expect(open(codex)).rejects.toThrow('more permissions')
    expect(runtime.createTerminal).toHaveBeenCalledTimes(1)
  })

  it.each<[RegExp, Parameters<typeof world>[0], RaceApproach]>([
    [/isn't installed/, { sources: { detectInstalled: async () => ['codex'] } }, claude],
    [/can't tell/, { sources: { detectInstalled: () => Promise.reject(new Error('x')) } }, claude],
    [/turned off/, { sources: { settings: () => ({ disabledTuiAgents: ['codex'] }) } }, codex],
    [
      /usage limit/,
      { sources: { readUsageLimit: () => ({ provider: 'codex', resetsAt: null }) } },
      codex
    ],
    [/cost can't be measured/, { maxCostUsd: 5 }, { ...codex, agent: 'gemini' }]
  ])('is refused before a race starts: %s', async (reason, options, approach) => {
    const { sessions, h } = world(options)
    expect(await sessions.refusal(h.row(), approach)).toMatch(reason)
  })

  it('leaves nothing running when it ends, or the race does, before it is ready', async () => {
    const { runtime, open } = world()
    runtime.waitForTerminal = async (handle) => ({
      handle,
      condition: 'tui-idle',
      satisfied: false,
      status: 'exited',
      exitCode: 1
    })
    await expect(open()).rejects.toThrow('ended while starting')
    expect(runtime.closeTerminalTab).toHaveBeenLastCalledWith('term-1')

    const stopping = new AbortController()
    runtime.waitForTerminal = async () => {
      stopping.abort()
      throw new Error('aborted')
    }
    await expect(open(claude, stopping.signal)).rejects.toThrow('stopped while starting')
    expect(runtime.closeTerminalTab).toHaveBeenLastCalledWith('term-2')
  })

  it("doesn't count the time in which it waited for a person", async () => {
    const { h, open, signal, asked } = world()
    const session = await open()
    h.observeIteration.mockImplementationOnce(async ({ onNeedsYou, onResumed }) => {
      h.state.clock += MINUTE
      onNeedsYou('interactive-prompt')
      h.state.clock += 5 * MINUTE
      expect(session.waitedMs()).toBe(5 * MINUTE)
      onResumed()
      h.state.clock += MINUTE
      return { kind: 'settled', settledAt: h.state.clock }
    })
    await session.send(async () => 'work', signal)
    expect(await session.observe(signal)).toMatchObject({ kind: 'settled' })
    expect(session.waitedMs()).toBe(5 * MINUTE)
    expect(asked).toEqual([true, false])
  })

  it('sends its prompt once a person has stopped typing, and not after the race ended', async () => {
    const { h, open, signal, asked } = world()
    const session = await open()
    h.typing.busy = 3
    await session.send(async () => 'work', signal)
    expect(h.prompts).toEqual([{ handle: 'term-1', prompt: 'work' }])
    expect(session.waitedMs()).toBeGreaterThan(0)
    // whoever types there needs no notice about it
    expect(asked).toEqual([])

    const ending = new AbortController()
    h.typing.busy = 3
    h.userInputSince.mockImplementation(() => {
      ending.abort()
      return true
    })
    await expect(session.send(async () => 'more', ending.signal)).rejects.toThrow('stopped before')
    expect(h.prompts).toHaveLength(1)
  })

  it('composes the prompt again for each try, and writes nothing once it may not', async () => {
    const { h, open, signal } = world()
    const session = await open()
    h.runtime.sendTerminalAgentPrompt.mockRejectedValueOnce(new Error('agent_prompt_blocked'))
    const compose = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('work')
      .mockRejectedValueOnce(new Error('no longer allowed'))
    await expect(session.send(compose, signal)).rejects.toThrow('no longer allowed')
    expect(h.runtime.sendTerminalAgentPrompt).toHaveBeenCalledTimes(1)
    expect(h.prompts).toEqual([])
  })

  it('counts as stopped only when the host saw it go', async () => {
    const { runtime, open } = world()
    const session = await open()
    runtime.closeTerminalTab.mockResolvedValueOnce({
      handle: 'term-1',
      tabId: 'tab-1',
      closeMode: 'tab',
      ptyKilled: false
    })
    expect(await session.stop()).toBe(false)
    expect(await session.stop()).toBe(true)
  })

  it('reports what its session used, which stays unknown when nobody can read it', async () => {
    const { h, open } = world()
    const session = await open()
    expect(await session.readUsage()).toBeNull()

    h.tools.readSession.mockReturnValue('s-1')
    expect(await session.readUsage()).toBeNull()
    h.tools.readSessionUsage.mockResolvedValue({ costUsd: null, totalTokens: 5 })
    expect(await session.readUsage()).toBeNull()

    h.tools.readSessionUsage.mockResolvedValue({ costUsd: 0.5, totalTokens: 5 })
    await session.stop()
    h.tools.readSession.mockReturnValue(null)
    expect(await session.readUsage()).toEqual({
      sourceKey: 'claude:s-1',
      costUsd: 0.5,
      isPartial: false
    })
  })
})

describe('what an earlier process left in a worktree', () => {
  const ran = {
    agent: 'claude' as const,
    model: null,
    effort: null,
    worktreeId: 'repo::/w1',
    paneKey: 'tab-9:leaf-9',
    ptyId: 'pty-9',
    sessionId: null
  }

  it('is gone once the host lists no process there', async () => {
    const { runtime, running, sessions } = world()
    runtime.getPtyLivenessVerdict.mockReturnValue({ status: 'exited' })
    expect(await sessions.closeIn('repo::/w1', ran)).toBe(true)
    expect(runtime.closeTerminalsForWorktree).toHaveBeenCalledWith('id:repo::/w1')
    expect(runtime.listTerminals).toHaveBeenCalledWith('id:repo::/w1', expect.any(Number), {
      requireFreshPtyLiveness: true
    })

    running.push({ handle: 'term-9', ptyId: 'pty-9' })
    expect(await sessions.closeIn('repo::/w1', ran)).toBe(false)
  })

  it('is ended later without touching what else runs there by then', async () => {
    const { runtime, running, sessions } = world()
    running.push(
      { handle: 'term-8', ptyId: 'pty-of-a-person' },
      { handle: 'term-9', ptyId: 'pty-9' }
    )
    expect(await sessions.endLeftBehind(ran)).toBe(true)
    expect(runtime.closeTerminalTab.mock.calls).toEqual([['term-9']])
    expect(runtime.closeTerminalsForWorktree).not.toHaveBeenCalled()

    running.pop()
    runtime.getPtyLivenessVerdict.mockReturnValue({ status: 'exited' })
    expect(await sessions.endLeftBehind(ran)).toBe(true)
    runtime.getPtyLivenessVerdict.mockReturnValue({ status: 'unverifiable', reason: 'x' })
    expect(await sessions.endLeftBehind(ran)).toBe(false)
  })

  it.each(['live', 'unverifiable'] as const)(
    'is not gone while its agent is %s',
    async (status) => {
      const { runtime, sessions } = world()
      runtime.getPtyLivenessVerdict.mockReturnValue(
        status === 'live' ? { status, ptyIds: ['pty-9'] } : { status, reason: 'x' }
      )
      expect(await sessions.closeIn('repo::/w1', ran)).toBe(false)
    }
  )

  it('is unknown while the host cannot list its processes', async () => {
    const { runtime, sessions } = world()
    runtime.listTerminals.mockRejectedValue(new Error('terminal_liveness_unavailable'))
    await expect(sessions.closeIn('repo::/w1', null)).rejects.toThrow('unavailable')
  })
})
