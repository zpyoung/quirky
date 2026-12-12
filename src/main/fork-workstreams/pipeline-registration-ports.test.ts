import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import type * as nodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentLaunchResult } from '../../shared/agent-launch-intent'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { clearSkillRootScanCache } from '../skills/discovery'
import type { WorkstreamPipelinesDeps } from './pipeline-context'
import { makeStage } from './pipeline-test-fixtures'
import type { WorkstreamAuthorship } from './workstream-authorship'
import type * as hostReads from './workstream-host-reads'

const os = vi.hoisted(() => ({ home: '' }))
const launches = vi.hoisted(() => ({
  executeAgentLaunch: vi.fn(),
  callPeer: vi.fn(),
  agentRows: vi.fn(() => [] as { paneKey: string; phase: string }[])
}))

vi.mock('../agent-launch/agent-launch-executor', () => ({
  executeAgentLaunch: launches.executeAgentLaunch
}))
vi.mock('../runtime/rpc/methods/agent-launch-surfaces', () => ({
  agentLaunchSurfaceFactory: () => ({})
}))
vi.mock('../runtime/rpc/methods/agent-launch-worktree-creation', () => ({
  agentLaunchWorkspaceFactory: () => ({})
}))
vi.mock('./workstream-agent-rows', () => ({ readAgentRows: () => launches.agentRows() }))
vi.mock('./workstream-host-reads', async (importOriginal) => {
  const actual = await importOriginal<typeof hostReads>()
  return { ...actual, callPeer: launches.callPeer }
})

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof nodeOs>()
  return { ...actual, homedir: () => os.home }
})

import {
  createPipelineSessionPorts,
  createPipelineStageSkillLister,
  createSkillAvailabilityChecker,
  createStageWorkerLauncher
} from './pipeline-registration-ports'

const created: string[] = []

async function writeSkill(skillsRoot: string, folder: string): Promise<void> {
  await mkdir(join(skillsRoot, folder), { recursive: true })
  await writeFile(
    join(skillsRoot, folder, 'SKILL.md'),
    `---\nname: ${folder}\ndescription: ${folder} description\n---\n\nDo it.\n`,
    'utf8'
  )
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(value), 'utf8')
}

const store = { getSettings: () => ({ nativeChatUnsharedSkills: [] }) }

beforeEach(async () => {
  clearSkillRootScanCache()
  for (const name of ['HERMES_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  const root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-stage-skills-')))
  created.push(root)
  os.home = join(root, 'home')
  await mkdir(os.home, { recursive: true })
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await Promise.all(created.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('createPipelineStageSkillLister', () => {
  it('lists enabled plugin skills under names the launch check resolves in any workspace', async () => {
    const claude = join(os.home, '.claude')
    await writeSkill(join(claude, 'skills'), 'personal-skill')
    const installPath = join(claude, 'plugins', 'cache', 'market', 'quirk', '1.0.0')
    await writeSkill(join(installPath, 'skills'), 'brainstorming')
    await writeJson(join(claude, 'plugins', 'installed_plugins.json'), {
      version: 2,
      plugins: { 'quirk@market': [{ scope: 'user', installPath }] }
    })
    await writeJson(join(claude, 'settings.json'), { enabledPlugins: { 'quirk@market': true } })
    await writeSkill(
      join(os.home, '.codex', 'plugins', 'cache', 'openai', 'disabled-plugin', '1.0.0', 'skills'),
      'codex-only'
    )

    const skills = await createPipelineStageSkillLister(store)()

    expect(skills).toEqual(['personal-skill', 'quirk:brainstorming'])
    const workspace = join(dirname(os.home), 'workspace')
    await mkdir(workspace, { recursive: true })
    const check = createSkillAvailabilityChecker(store)
    for (const skill of skills) {
      const availability = await check({ skill, homePath: workspace, memberPath: null })
      expect(availability.existsOnHost).toBe(true)
    }
  })
})

describe('createStageWorkerLauncher', () => {
  type LaunchArgs = Parameters<WorkstreamPipelinesDeps['launchWorker']>[0]

  const root = '/repo/member'
  const taskWorktree = '/data/workstream-pipelines/ws/tasks/t1-a1'
  const localMember: Member = {
    hostId: LOCAL_EXECUTION_HOST_ID,
    workspaceKey: 'worktree:wt-1',
    ownership: 'owned',
    repoIdentity: null,
    branch: null,
    addedAt: '2026-12-07T00:00:00.000Z',
    addedBy: 'orchestrator'
  }
  const remoteMember: Member = { ...localMember, hostId: 'runtime:env-1' }
  const workstream: Workstream = {
    schemaVersion: 1,
    id: 'ws_0123456789',
    name: 'Test Workstream',
    slug: 'test-workstream',
    ownerHostId: LOCAL_EXECUTION_HOST_ID,
    home: {
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: 'folder:home-1',
      folderPath: '/tmp/home'
    },
    members: [localMember],
    anchorRepoId: null,
    tracker: null,
    branchBase: 'feat/test',
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'orch-1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run-1',
    liaison: null,
    todos: [],
    activity: [],
    settings: { workerCap: 4, defaultWorkerAgent: 'claude' },
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    archivedAt: null
  }
  const terminalResult: AgentLaunchResult = {
    outcome: { kind: 'terminal', handle: 'term_1' },
    worktreeId: 'wt-1',
    receipt: { mode: 'terminal', preferred: 'terminal', reason: 'requested', detail: 'terminal' }
  }
  const recordTerminalWorker = vi.fn(() => Promise.resolve())
  // SAFETY: the launcher only calls recordTerminalWorker on the authorship it is given.
  const authorship = { recordTerminalWorker } as unknown as WorkstreamAuthorship
  // SAFETY: the launcher only calls showTerminalWorkspaceLaunchScope; the launch ports are mocked.
  const runtime = {
    showTerminalWorkspaceLaunchScope: () =>
      Promise.resolve({ id: 'wt-1', path: root, connectionId: null })
  } as unknown as QuirkyRuntimeService

  function launchArgs(overrides: Partial<LaunchArgs>): LaunchArgs {
    return {
      workstream,
      stage: makeStage({ id: 'implement', name: 'Implement' }),
      role: 'work',
      member: localMember,
      memberPath: null,
      surface: 'chat',
      agent: 'claude',
      model: null,
      effort: null,
      brief: 'do it',
      readOnly: false,
      interactive: false,
      additionalDirectories: [],
      ...overrides
    }
  }

  beforeEach(() => {
    launches.executeAgentLaunch.mockResolvedValue(terminalResult)
    launches.callPeer.mockResolvedValue(terminalResult)
  })

  afterEach(() => {
    launches.executeAgentLaunch.mockReset()
    launches.callPeer.mockReset()
    recordTerminalWorker.mockClear()
  })

  function launchedIntent(): Record<string, unknown> {
    return launches.executeAgentLaunch.mock.calls.at(0)?.at(0).intent
  }

  it('starts a scoped worker in its task worktree and records the terminal it lands in', async () => {
    const launcher = createStageWorkerLauncher(runtime, authorship)

    const result = await launcher(launchArgs({ memberPath: taskWorktree }))

    expect(launchedIntent()).toMatchObject({
      cwd: taskWorktree,
      target: { worktree: 'wt-1', workspacePath: root }
    })
    expect(result).toEqual({ sessionId: 'term_1', surface: 'terminal' })
    expect(recordTerminalWorker).toHaveBeenCalledWith(
      expect.objectContaining({ memberKey: 'worktree:wt-1', sessionId: 'term_1' })
    )
  })

  it.each([
    ['the workspace root', root],
    ['no path', null]
  ])('adds no start directory when the member path is %s', async (_label, memberPath) => {
    const launcher = createStageWorkerLauncher(runtime, authorship)

    await launcher(launchArgs({ memberPath }))

    expect(launchedIntent()).not.toHaveProperty('cwd')
  })

  it('sends the peer-side task worktree as cwd on a remote launch', async () => {
    const launcher = createStageWorkerLauncher(runtime, authorship)

    await launcher(launchArgs({ member: remoteMember, memberPath: taskWorktree }))

    expect(launches.callPeer).toHaveBeenCalledWith(
      runtime,
      'env-1',
      'agent.launch',
      expect.objectContaining({ cwd: taskWorktree, surface: 'terminal' })
    )
  })

  it('adds no cwd to a remote launch without a member path', async () => {
    const launcher = createStageWorkerLauncher(runtime, authorship)

    await launcher(launchArgs({ member: remoteMember }))

    expect(launches.callPeer.mock.calls.at(0)?.at(3)).not.toHaveProperty('cwd')
  })
})

describe('createPipelineSessionPorts', () => {
  // SAFETY: the ports only read the peer-call seams; the agent rows and peer calls are mocked.
  const runtime = {
    resolveOrchestrationWorkerServer: (environmentId: string) => ({ environmentId })
  } as unknown as QuirkyRuntimeService

  afterEach(() => {
    launches.agentRows.mockReset()
    launches.callPeer.mockReset()
  })

  it('keeps a terminal-hosted worker with a chat binding alive while its terminal is', async () => {
    launches.agentRows.mockReturnValue([{ paneKey: 'term_local1', phase: 'working' }])
    const ports = createPipelineSessionPorts(runtime)

    expect(await ports.observeSession({ surface: 'chat', sessionId: 'term_local1' })).toMatchObject(
      { alive: true, status: 'working' }
    )
  })

  it('reports that worker ended once its terminal is gone', async () => {
    launches.agentRows.mockReturnValue([])
    const ports = createPipelineSessionPorts(runtime)

    expect(await ports.observeSession({ surface: 'chat', sessionId: 'term_local1' })).toMatchObject(
      { alive: false }
    )
  })

  it('reports a finished turn when a terminal worker goes idle after working', async () => {
    const ports = createPipelineSessionPorts(runtime)
    const binding = { surface: 'terminal', sessionId: 'term_local2' } as const
    launches.agentRows.mockReturnValue([{ paneKey: 'term_local2', phase: 'working' }])
    await ports.observeSession(binding)
    launches.agentRows.mockReturnValue([{ paneKey: 'term_local2', phase: 'idle' }])

    expect(await ports.observeSession(binding)).toMatchObject({
      alive: true,
      status: 'idle',
      hasCompletedTurn: true
    })
  })

  it('asks the peer about a remote worker and treats an unreachable peer as alive', async () => {
    const ports = createPipelineSessionPorts(runtime)
    launches.callPeer.mockRejectedValue(new Error('timed out'))

    expect(await ports.isSessionAlive('term_remote1')).toBe(false)
    const binding = {
      surface: 'terminal',
      sessionId: 'term_remote1',
      hostId: 'runtime:env-1'
    } as const
    expect(await ports.observeSession(binding)).toMatchObject({ alive: true })
    expect(await ports.isSessionAlive('term_remote1')).toBe(true)
  })

  it('reports a remote worker the peer says exited as ended', async () => {
    const ports = createPipelineSessionPorts(runtime)
    launches.callPeer.mockRejectedValue(new Error('terminal_exited'))
    const binding = {
      surface: 'terminal',
      sessionId: 'term_remote2',
      hostId: 'runtime:env-1'
    } as const

    expect(await ports.observeSession(binding)).toMatchObject({ alive: false })
    expect(await ports.isSessionAlive('term_remote2')).toBe(false)
  })
})
