import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentLaunchOverrides } from '../../shared/fork-automation-launch-settings/agent-launch-overrides'
import type { LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import type { LoopAgentMemberView } from '../../shared/fork-loops/loop-agent-report'
import {
  createChangeWorld,
  removeChangeWorlds,
  TO_SECOND,
  type ChangeWorld
} from './loop-agent-change.test-support'
import {
  createAgentHostSources,
  loopAgentMembers,
  loopAgentsRecord,
  type AgentHostSources
} from './loop-agent-host-facts'
import { TWO_AGENTS } from './loop-agent-plan.test-support'

afterEach(removeChangeWorlds)

const ASK_CLAUDE: AgentLaunchOverrides = { optionValues: { permissionMode: 'ask' } }

function sourcesOf(over: Partial<AgentHostSources> = {}): AgentHostSources {
  return {
    detectInstalled: async () => ['claude', 'codex', 'gemini'],
    settings: () => ({}),
    readUsageLimit: () => null,
    acceptsOpenCodeModel: async () => false,
    ...over
  }
}

async function membersOf(
  world: ChangeWorld,
  over: Partial<AgentHostSources> = {},
  plan: Pick<LoopAgentPlan, 'pool'> = TWO_AGENTS
): Promise<LoopAgentMemberView[]> {
  const { agents, loops } = world.host
  return loopAgentMembers(world.row(), plan, sourcesOf(over), {
    record: loopAgentsRecord('loop-1', agents, loops),
    now: 5000
  })
}

async function secondOf(...args: Parameters<typeof membersOf>) {
  const [, second] = await membersOf(...args)
  return second?.eligibility
}

describe('who may work on a loop', () => {
  it('lists its own agent and everyone the person allowed, as they would be started', async () => {
    expect(await membersOf(createChangeWorld())).toEqual([
      expect.objectContaining({
        id: 'main',
        agent: 'claude',
        // what Claude starts with until someone changes its arguments
        permission: 'full-access',
        eligibility: { eligible: true, notes: [] }
      }),
      {
        id: 'second',
        agent: 'codex',
        model: 'gpt-5.5-codex',
        effort: null,
        permission: 'ask',
        eligibility: { eligible: true, notes: ['model-not-confirmed'] }
      }
    ])
  })

  it.each<[string, Partial<AgentHostSources>]>([
    ['not-installed', { detectInstalled: async () => ['claude'] }],
    [
      'install-unknown',
      { detectInstalled: () => Promise.reject(new Error('the host did not answer')) }
    ],
    ['turned-off', { settings: () => ({ disabledTuiAgents: ['codex'] }) }],
    [
      'usage-limit',
      {
        readUsageLimit: (agent) =>
          agent === 'codex' ? { provider: 'codex', resetsAt: 9000 } : null
      }
    ]
  ])('says why another agent may not: %s', async (reason, over) => {
    expect(await secondOf(createChangeWorld(), over)).toEqual({
      eligible: false,
      reasons: [reason]
    })
  })

  it('leaves out an agent whose cost nothing here reads, once cost is limited', async () => {
    const pool = { pool: [{ id: 'second', agent: 'gemini' as const }] }
    expect(await secondOf(createChangeWorld(), {}, pool)).toMatchObject({ eligible: true })
    const limited = createChangeWorld({ config: { caps: { maxCostUsd: 5 } } })
    expect(await secondOf(limited, {}, pool)).toEqual({
      eligible: false,
      reasons: ['cost-unmeasured']
    })
  })

  it('remembers what failed to start and what has worked', async () => {
    const world = createChangeWorld()
    world.during.launch = () => {
      throw new Error('not signed in')
    }
    await world.change()
    expect(await secondOf(world)).toEqual({ eligible: false, reasons: ['failed-to-start'] })

    world.host.agents.clearFailedStarts('loop-1')
    world.during.launch = undefined
    await world.change(TO_SECOND)
    const turn = { n: 1, promptSent: 'go', startedAt: 1, endedAt: 2 }
    world.host.loops.insertIteration('loop-1', { ...turn, attempt: 0, endReason: 'crashed' })
    expect(await secondOf(world)).toEqual({ eligible: true, notes: ['model-not-confirmed'] })
    world.host.loops.insertIteration('loop-1', { ...turn, attempt: 1, endReason: 'settled' })
    expect(await secondOf(world)).toEqual({ eligible: true, notes: [] })
  })
})

describe('what an agent may do compared with the one the person chose', () => {
  const withMode = (agent: 'claude' | 'codex', permissionMode?: string) => ({
    pool: [{ id: 'second', agent, ...(permissionMode ? { permissionMode } : {}) }]
  })
  const claude = (permissionMode?: string) => withMode('claude', permissionMode)

  it('counts the arguments this host adds to every start', async () => {
    const world = createChangeWorld({ loop: { launchOverrides: ASK_CLAUDE } })
    // no mode was chosen, so it would get full access from its default arguments
    expect(await secondOf(world, {}, claude())).toEqual({
      eligible: false,
      reasons: ['more-permissions']
    })
    const manual = { settings: () => ({ agentDefaultArgs: { claude: '' } }) }
    expect(await secondOf(world, manual, claude())).toMatchObject({ eligible: true })
    expect(await secondOf(world, {}, claude('ask'))).toMatchObject({ eligible: true })
  })

  it.each([
    ['claude', 'plan'],
    ['claude', 'ask'],
    ['claude', 'accept-edits'],
    ['claude', 'auto'],
    ['claude', 'full-access'],
    ['codex', 'ask'],
    ['codex', 'auto'],
    ['codex', 'full-access']
  ] as const)(
    'starts %s in the chosen mode %s, whatever its default arguments are',
    async (agent, mode) => {
      const pool = [{ id: 'second', agent, permissionMode: mode }]
      const world = createChangeWorld()
      for (const args of [undefined, '', '--verbose', '--permission-mode plan --verbose']) {
        const settings = () => (args === undefined ? {} : { agentDefaultArgs: { [agent]: args } })
        const [, second] = await membersOf(world, { settings }, { pool })
        expect(second?.permission).toBe(mode)
      }
    }
  )

  it("counts what this host's own command allows, which no chosen mode takes back", async () => {
    const world = createChangeWorld({ loop: { launchOverrides: ASK_CLAUDE } })
    const codex = 'codex --dangerously-bypass-approvals-and-sandbox'
    const settings = () => ({ agentCmdOverrides: { codex } })
    expect(await secondOf(world, { settings }, withMode('codex', 'ask'))).toEqual({
      eligible: false,
      reasons: ['more-permissions']
    })
  })

  it('lets an agent stand in for itself when its own command has full access', async () => {
    const world = createChangeWorld({ loop: { launchOverrides: ASK_CLAUDE } })
    const claudeCommand = 'claude --permission-mode bypassPermissions'
    const settings = () => ({ agentCmdOverrides: { claude: claudeCommand } })
    expect(await secondOf(world, { settings }, claude('ask'))).toMatchObject({ eligible: true })
  })

  it('reads the mode of an agent that takes it from its environment', async () => {
    const goose = createChangeWorld({ loop: { agent: 'goose', launchOverrides: null } })
    const [main] = await membersOf(goose)
    expect(main?.permission).toBe('full-access')
    expect(await secondOf(goose, {}, withMode('codex', 'ask'))).toMatchObject({ eligible: true })
  })

  it('counts the lower of the two ways the chosen agent can be started', async () => {
    // in the background its own arguments replace the ones with full access
    const world = createChangeWorld({ loop: { launchOverrides: { agentArgs: '' } } })
    const [main] = await membersOf(world)
    expect(main?.permission).toBe('ask')
    expect(await secondOf(world, {}, claude('accept-edits'))).toEqual({
      eligible: false,
      reasons: ['more-permissions']
    })
  })
})

describe('createAgentHostSources', () => {
  it('cannot tell what is installed on a host that nothing here serves', async () => {
    const sources = createAgentHostSources({
      settings: () => ({}),
      readUsageLimit: () => null,
      runtime: {
        resolveAgentDetectionHost: async () => ({ kind: 'ssh', connectionId: 'ssh-1' }),
        probeOrchestrationOpenCodeModelLaunchSupport: vi.fn(async () => true)
      }
    })
    const [main] = await loopAgentMembers(createChangeWorld().row(), { pool: [] }, sources, {
      record: null,
      now: 5000
    })
    expect(main?.eligibility).toEqual({ eligible: false, reasons: ['install-unknown'] })
  })
})
