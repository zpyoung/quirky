import { mkdir, mkdtemp, readdir, readlink, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import { agentSessionRecordFixture } from '../agent-session-record-test-fixture'
import { clearSkillRootScanCache } from '../../skills/discovery'
import { createSharedSkillPreparer, type PrepareSharedSkillsInput } from './shared-skill-launch'
import { SharedSkillSessionRegistry } from './shared-skill-session-registry'

const created: string[] = []

async function skill(skillsRoot: string, folder: string): Promise<string> {
  const directory = join(skillsRoot, folder)
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, 'SKILL.md'),
    `---\nname: ${folder}\ndescription: ${folder} description\n---\n\nDo it.\n`,
    'utf8'
  )
  return await realpath(directory)
}

type Harness = {
  record: AgentSessionRecord
  home: string
  workspace: string
  state: string
  registry: SharedSkillSessionRegistry
  unshared: string[]
  prepare: (
    overrides?: Partial<PrepareSharedSkillsInput>
  ) => ReturnType<ReturnType<typeof createSharedSkillPreparer>>
}

async function harness(provider: 'codex' | 'claude' = 'codex'): Promise<Harness> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-shared-launch-')))
  created.push(root)
  const home = join(root, 'home')
  const workspace = join(root, 'workspace')
  const state = join(root, 'state')
  for (const directory of [home, workspace, state]) {
    await mkdir(directory, { recursive: true })
  }
  const registry = new SharedSkillSessionRegistry()
  const unshared: string[] = []
  const prepareLaunch = createSharedSkillPreparer({
    stateDirectory: state,
    unsharedSkillPaths: () => unshared,
    registry,
    homeDir: home
  })
  const record: AgentSessionRecord = {
    ...agentSessionRecordFixture({ sessionId: 'chat-1' }),
    provider,
    accountHome:
      provider === 'codex'
        ? { variable: 'CODEX_HOME', path: join(home, '.codex') }
        : { variable: 'CLAUDE_CONFIG_DIR', path: join(home, '.claude') }
  }
  return {
    record,
    home,
    workspace,
    state,
    registry,
    unshared,
    prepare: (overrides = {}) =>
      prepareLaunch({
        record,
        launchDirectory: workspace,
        channel: provider === 'codex' ? 'codex-roots' : 'claude',
        quirkySkillsRoot: null,
        ...overrides
      })
  }
}

beforeEach(() => {
  clearSkillRootScanCache()
  for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR', 'GROK_HOME']) {
    vi.stubEnv(name, '')
  }
  vi.spyOn(console, 'info').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await Promise.all(created.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('preparing a chat engine start for shared skills', () => {
  it("bundles another engine's skill for Codex and records the launch for the session", async () => {
    const h = await harness()
    const source = await skill(join(h.home, '.claude', 'skills'), 'review')
    const launch = await h.prepare()
    expect(launch).not.toBeNull()
    expect(launch?.view.channel).toBe('codex-roots')
    expect(launch?.view.entries.map(({ skill, state }) => [skill.displayName, state])).toEqual([
      ['review', 'delivered']
    ])
    expect(await readlink(join(launch!.bundle!.skillRoot, 'review'))).toBe(source)
    expect(launch?.snapshot.entries).toEqual([
      expect.objectContaining({ state: 'delivered', contentHash: expect.any(String) })
    ])
    expect(launch?.deliveryRefused).toBe(false)
    expect(h.registry.get('chat-1')).toBe(launch)
  })

  it('logs one line naming the engine, channel, counts and bundle', async () => {
    const h = await harness()
    await skill(join(h.home, '.claude', 'skills'), 'review')
    const launch = await h.prepare()
    expect(console.info).toHaveBeenCalledWith(
      `[shared-skills] codex channel=codex-roots native=0 delivered=1 pickToUse=0 bundle=${launch!.bundle!.root}`
    )
  })

  it('offers a skill as pick-to-use, with no bundle, when the engine has no channel', async () => {
    const h = await harness()
    await skill(join(h.home, '.claude', 'skills'), 'review')
    const launch = await h.prepare({ channel: 'none' })
    expect(launch?.bundle).toBeNull()
    expect(launch?.view.entries.map(({ state }) => state)).toEqual(['pickToUse'])
  })

  it('leaves out a skill the owner switched off, read at each start', async () => {
    const h = await harness()
    const source = await skill(join(h.home, '.claude', 'skills'), 'review')
    h.unshared.push(join(source, 'SKILL.md'))
    const launch = await h.prepare()
    expect(launch?.view.entries).toEqual([])
    expect(launch?.bundle).toBeNull()
  })

  it("lists Quirky's own skills as delivered without bundling them", async () => {
    const h = await harness()
    const quirkyRoot = join(h.home, 'app', 'skills')
    await skill(quirkyRoot, 'quirky-chat-visuals')
    const launch = await h.prepare({ quirkySkillsRoot: quirkyRoot })
    expect(launch?.view.entries.map(({ skill, state }) => [skill.source.kind, state])).toEqual([
      ['quirky', 'delivered']
    ])
    expect(launch?.bundle).toBeNull()
  })

  it('delivers Quirky skills through a bundle of only the shared ones once one is switched off', async () => {
    const h = await harness()
    const quirkyRoot = join(h.home, 'app', 'skills')
    const visuals = await skill(quirkyRoot, 'quirky-chat-visuals')
    const brainstorm = await skill(quirkyRoot, 'quirky-brainstorm')
    h.unshared.push(join(brainstorm, 'SKILL.md'))

    const launch = await h.prepare({ quirkySkillsRoot: quirkyRoot })

    expect(launch?.quirkyFiltered).toBe(true)
    expect(launch?.view.entries.map(({ skill }) => skill.displayName)).toEqual([
      'quirky-chat-visuals'
    ])
    expect(await readdir(launch!.bundle!.quirky!.skillRoot)).toEqual(['quirky-chat-visuals'])
    expect(await readlink(join(launch!.bundle!.quirky!.skillRoot, 'quirky-chat-visuals'))).toBe(
      visuals
    )
    expect(await readdir(join(launch!.bundle!.quirky!.pluginDir, 'skills'))).toEqual([
      'quirky-chat-visuals'
    ])
  })

  it('offers the remaining Quirky skills as pick-to-use when their filtered bundle cannot be built', async () => {
    const h = await harness('claude')
    const quirkyRoot = join(h.home, 'app', 'skills')
    await skill(quirkyRoot, 'quirky-chat-visuals')
    const brainstorm = await skill(quirkyRoot, 'quirky-brainstorm')
    h.unshared.push(join(brainstorm, 'SKILL.md'))
    const notADirectory = join(h.state, 'a-file')
    await writeFile(notADirectory, 'x')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const prepareLaunch = createSharedSkillPreparer({
      stateDirectory: notADirectory,
      unsharedSkillPaths: () => h.unshared,
      registry: h.registry,
      homeDir: h.home
    })

    const launch = await prepareLaunch({
      record: h.record,
      launchDirectory: h.workspace,
      channel: 'claude',
      quirkySkillsRoot: quirkyRoot
    })

    expect(launch?.quirkyFiltered).toBe(true)
    expect(launch?.bundle).toBeNull()
    expect(launch?.view.entries.map(({ skill, state }) => [skill.displayName, state])).toEqual([
      ['quirky-chat-visuals', 'pickToUse']
    ])
    expect(h.registry.get(h.record.sessionId)?.view.entries.map(({ state }) => state)).toEqual([
      'pickToUse'
    ])
  })

  it('leaves Quirky skills to the folder they ship in while all of them are shared', async () => {
    const h = await harness()
    const quirkyRoot = join(h.home, 'app', 'skills')
    await skill(quirkyRoot, 'quirky-chat-visuals')

    const launch = await h.prepare({ quirkySkillsRoot: quirkyRoot })

    expect(launch?.quirkyFiltered).toBeUndefined()
    expect(launch?.bundle?.quirky).toBeUndefined()
  })

  it('carries why an engine with no channel offers its skills as pick-to-use', async () => {
    const h = await harness()
    await skill(join(h.home, '.claude', 'skills'), 'review')

    const gated = await h.prepare({ channel: 'none', noChannelReason: 'cli-version' })
    expect(gated?.view.pickToUseReason).toBe('cli-version')

    const never = await h.prepare({ channel: 'none' })
    expect(never?.view.pickToUseReason).toBeUndefined()
  })

  it("treats the engine's own account home as native, not delivered", async () => {
    const h = await harness('claude')
    const customHome = join(h.home, 'work-claude')
    await skill(join(customHome, 'skills'), 'review')
    const launch = await h.prepare({ accountHomes: { claude: customHome } })
    expect(launch?.view.entries.map(({ state }) => state)).toEqual(['native'])
    expect(launch?.bundle).toBeNull()
  })

  it('records pick-to-use instead of a delivery it could not build', async () => {
    const h = await harness()
    await skill(join(h.home, '.claude', 'skills'), 'review')
    const notADirectory = join(h.state, 'a-file')
    await writeFile(notADirectory, 'x')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const prepareLaunch = createSharedSkillPreparer({
      stateDirectory: notADirectory,
      unsharedSkillPaths: () => [],
      registry: h.registry,
      homeDir: h.home
    })
    const launch = await prepareLaunch({
      record: h.record,
      launchDirectory: h.workspace,
      channel: 'codex-roots',
      quirkySkillsRoot: null
    })
    expect(warn).toHaveBeenCalled()
    expect(launch?.bundle).toBeNull()
    expect(launch?.view.channel).toBe('none')
    expect(launch?.view.entries.map(({ state }) => state)).toEqual(['pickToUse'])
  })

  it('returns null, once logged, and records nothing when preparation throws', async () => {
    const h = await harness()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const prepareLaunch = createSharedSkillPreparer({
      stateDirectory: h.state,
      unsharedSkillPaths: () => {
        throw new Error('settings unreadable')
      },
      registry: h.registry,
      homeDir: h.home
    })
    await expect(
      prepareLaunch({
        record: h.record,
        launchDirectory: h.workspace,
        channel: 'none',
        quirkySkillsRoot: null
      })
    ).resolves.toBeNull()
    expect(warn).toHaveBeenCalledOnce()
    expect(h.registry.get('chat-1')).toBeUndefined()
  })
})
