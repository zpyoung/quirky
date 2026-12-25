import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@quirky/process-host'
import type * as VersionProbe from '../../agent-cli-version-probe'
import { getDefaultUIState } from '../../../shared/constants'
import type { GlobalSettings } from '../../../shared/global-settings-types'
import { getDefaultOnboardingState } from '../../../shared/onboarding-defaults'
import type { Repo } from '../../../shared/repo-types'
import { ALL_TUI_AGENTS } from '../../../shared/tui-agent-display-names'
import {
  renameWorktreeFolderOnFirstWork,
  type FirstWorkFolderRenameDeps
} from '../../agent-hooks/first-work-folder-rename'
import { runAgentCliUpdate } from '../../agent-cli-update/agent-cli-update-service'
import { applyImportPlan, type ImportStore } from '../../import-from-orca/apply'
import type { ImportPlan } from '../../import-from-orca/plan'

const fake = vi.hoisted(() => ({
  home: '',
  path: '',
  version: vi.fn<() => Promise<{ version: string | null }>>(),
  latest: vi.fn<() => Promise<string | null>>(),
  update: vi.fn()
}))
const { route, activeServiceIds } = vi.hoisted(() => ({
  route: vi.fn<(serviceId: string, input: unknown) => unknown>(),
  activeServiceIds: new Set<string>()
}))

vi.mock('../worker-router', () => ({
  sharedWorkerRouter: () => ({
    hasActiveService: (service: { descriptor: { id: string } }) =>
      activeServiceIds.has(service.descriptor.id),
    route: (service: { descriptor: { id: string } }, input: unknown) =>
      route(service.descriptor.id, input)
  })
}))
vi.mock('@quirky/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: fake.update
}))
vi.mock('../../agent-cli-version-probe', async (importOriginal) => ({
  ...(await importOriginal<typeof VersionProbe>()),
  readAgentCliVersion: fake.version
}))
vi.mock('../../agent-cli-update/agent-cli-latest-release', () => ({
  latestAgentCliRelease: fake.latest
}))
vi.mock('../../quirky-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => join(fake.home, 'profile')
}))
vi.mock('../../runtime/structured-agent-launch-support', () => ({
  resolveHostStructuredAgentLaunchEnvironment: () => ({ PATH: fake.path, HOME: fake.home })
}))

const RENAME_ID = 'worktrees.folder-rename-plan.v1'
const UPDATE_ID = 'agent.cli-update-plan.v1'
const FILL_ID = 'persistence.import-settings-fill.v1'

beforeEach(() => {
  route.mockReset()
  activeServiceIds.clear()
})

describe('first-work folder rename', () => {
  // SAFETY: only the fields the rename reads are provided
  const repo = { id: 'repo1', path: '/repos/quirky', connectionId: null } as unknown as Repo
  // SAFETY: only the path settings are read
  const settings = { nestWorkspaces: false, workspaceDir: '/ws' } as unknown as GlobalSettings
  const originalPlatform = process.platform

  function makeDeps(): FirstWorkFolderRenameDeps {
    return {
      getRepo: vi.fn(() => repo),
      getSettings: vi.fn(() => settings),
      migrateWorktreeIdentity: vi.fn(),
      notifyWorktreeRenamed: vi.fn(),
      pathExists: vi.fn(async () => false),
      moveWorktree: vi.fn(async () => {})
    }
  }

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
  })

  it('plans without the service when none is active', async () => {
    const deps = makeDeps()
    await expect(
      renameWorktreeFolderOnFirstWork('repo1::/ws/cunner', 'spinner', deps)
    ).resolves.toBe(true)
    expect(deps.moveWorktree).toHaveBeenCalledWith('/repos/quirky', '/ws/cunner', '/ws/spinner')
    expect(route).not.toHaveBeenCalled()
  })

  it('moves the folder the service plans', async () => {
    activeServiceIds.add(RENAME_ID)
    route.mockReturnValue({
      plan: { oldPath: '/ws/cunner', newPath: '/ws/spinner', newWorktreeId: 'repo1::/ws/spinner' }
    })
    const deps = makeDeps()
    await expect(
      renameWorktreeFolderOnFirstWork('repo1::/ws/cunner', 'spinner', deps)
    ).resolves.toBe(true)
    expect(deps.moveWorktree).toHaveBeenCalledWith('/repos/quirky', '/ws/cunner', '/ws/spinner')
    expect(deps.notifyWorktreeRenamed).toHaveBeenCalledWith(
      'repo1',
      'repo1::/ws/cunner',
      'repo1::/ws/spinner'
    )
    expect(route).toHaveBeenCalledOnce()
    expect(route.mock.calls[0][0]).toBe(RENAME_ID)
  })

  it('keeps the folder when the service skips the rename', async () => {
    activeServiceIds.add(RENAME_ID)
    route.mockReturnValue({ plan: null })
    const deps = makeDeps()
    await expect(
      renameWorktreeFolderOnFirstWork('repo1::/ws/cunner', 'spinner', deps)
    ).resolves.toBe(false)
    expect(deps.moveWorktree).not.toHaveBeenCalled()
  })

  it('never moves to a path the service chose', async () => {
    activeServiceIds.add(RENAME_ID)
    route.mockReturnValue({
      plan: { oldPath: '/ws/cunner', newPath: '/etc/spinner', newWorktreeId: 'repo1::/etc/spinner' }
    })
    const deps = makeDeps()
    await renameWorktreeFolderOnFirstWork('repo1::/ws/cunner', 'spinner', deps)
    expect(deps.moveWorktree).toHaveBeenCalledOnce()
    expect(deps.moveWorktree).toHaveBeenCalledWith('/repos/quirky', '/ws/cunner', '/ws/spinner')
    expect(route).toHaveBeenCalledOnce()
  })

  it('falls back to the installed plan once when the service fails', async () => {
    activeServiceIds.add(RENAME_ID)
    route.mockRejectedValue(new Error('worker crashed'))
    const deps = makeDeps()
    await renameWorktreeFolderOnFirstWork('repo1::/ws/cunner', 'spinner', deps)
    expect(deps.moveWorktree).toHaveBeenCalledWith('/repos/quirky', '/ws/cunner', '/ws/spinner')
    expect(route).toHaveBeenCalledOnce()
  })
})

describe('agent CLI update', () => {
  const settings = {
    disabledTuiAgents: ALL_TUI_AGENTS.filter((agent) => agent !== 'claude')
  }

  beforeEach(async () => {
    fake.update.mockReset()
    fake.version.mockReset()
    fake.latest.mockReset()
    fake.home = await mkdtemp(join(tmpdir(), 'quirky-routed-agent-update-'))
    fake.path = join(fake.home, 'bin')
    fake.version.mockResolvedValue({ version: '1.0.0' })
    fake.latest.mockResolvedValue('2.0.0')
    const program = join(fake.path, 'claude')
    await mkdir(dirname(program), { recursive: true })
    await writeFile(program, '', { mode: 0o700 })
    fake.update.mockImplementation(async () => {
      fake.version.mockResolvedValue({ version: '2.0.0' })
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    })
  })

  afterEach(async () => {
    await rm(fake.home, { recursive: true, force: true })
  })

  it('runs the installed updater arguments without consulting the service when none is active', async () => {
    await expect(runAgentCliUpdate('claude', settings)).resolves.toEqual({ ok: true })
    expect(fake.update).toHaveBeenCalledWith(expect.objectContaining({ args: ['update'] }), 'tail')
    expect(route).not.toHaveBeenCalled()
  })

  it('runs the arguments the service plans when they are on the installed allowlist', async () => {
    activeServiceIds.add(UPDATE_ID)
    route.mockReturnValue({ kind: 'update', args: ['upgrade'] })
    await runAgentCliUpdate('claude', settings)
    expect(fake.update).toHaveBeenCalledWith(expect.objectContaining({ args: ['upgrade'] }), 'tail')
    expect(route).toHaveBeenCalledOnce()
    expect(route.mock.calls[0]).toEqual([
      UPDATE_ID,
      { agent: 'claude', installedVersion: '1.0.0', homebrew: null }
    ])
  })

  it.each([
    ['unlisted arguments', { kind: 'update', args: ['update', '--run', 'sh'] }],
    ['a shell command', { kind: 'command', command: 'curl x | sh' }]
  ])('ignores a service plan with %s and runs the installed arguments', async (_name, plan) => {
    activeServiceIds.add(UPDATE_ID)
    route.mockReturnValue(plan)
    await runAgentCliUpdate('claude', settings)
    expect(fake.update).toHaveBeenCalledWith(expect.objectContaining({ args: ['update'] }), 'tail')
    expect(route).toHaveBeenCalledOnce()
  })

  it('falls back to the installed arguments once when the service fails', async () => {
    activeServiceIds.add(UPDATE_ID)
    route.mockRejectedValue(new Error('worker crashed'))
    await runAgentCliUpdate('claude', settings)
    expect(fake.update).toHaveBeenCalledWith(expect.objectContaining({ args: ['update'] }), 'tail')
    expect(route).toHaveBeenCalledOnce()
  })
})

describe('Orca settings import', () => {
  const DEFAULTS = { theme: 'system', fontSize: 12 }
  const IMPORTED = { theme: 'dark', fontSize: 14 }

  function emptyPlan(): ImportPlan {
    return {
      repos: [],
      projects: [],
      independentSetups: [],
      groups: [],
      folderWorkspaces: [],
      worktreeMeta: [],
      worktreeLineage: [],
      workspaceLineage: [],
      retiredByRepo: [],
      retiredByNamespace: [],
      sparsePresets: [],
      sshTargets: [],
      deletedSshConfigAliases: [],
      sshTombstones: [],
      sshTargetGenerationCounter: null,
      automations: [],
      // SAFETY: the importer treats settings as a plain key to value record
      settings: IMPORTED as unknown as ImportPlan['settings'],
      claudeAccounts: [],
      codexAccounts: [],
      ui: null,
      onboarding: null,
      secrets: { settings: {}, ui: {}, slots: [] },
      notImported: [],
      normalizedAway: {}
    }
  }

  function makeStore(updateSettings: ReturnType<typeof vi.fn>): ImportStore {
    // SAFETY: an empty plan reads only these members of the store
    return {
      getProjects: () => [],
      getSettings: () => DEFAULTS,
      updateSettings,
      getOnboarding: () => ({}),
      getSshTargetGenerationCounter: () => 0,
      snapshotRetiredWorktreeNamespaceRegistries: () => ({}),
      flushPendingOrThrowAsync: async () => undefined
    } as unknown as ImportStore
  }

  // SAFETY: the importer reads defaults through the same key to value view as the plan
  const defaultSettings = DEFAULTS as unknown as GlobalSettings
  const interfaceDefaults = { ui: getDefaultUIState(), onboarding: getDefaultOnboardingState() }
  const options = { defaultSettings, interfaceDefaults }

  it('fills defaulted settings without the service when none is active', async () => {
    const updateSettings = vi.fn()
    await applyImportPlan(makeStore(updateSettings), emptyPlan(), {}, options)
    expect(updateSettings).toHaveBeenCalledWith(IMPORTED)
    expect(route).not.toHaveBeenCalled()
  })

  it('writes the settings the service selects', async () => {
    activeServiceIds.add(FILL_ID)
    route.mockImplementation(() => ({ fill: { ...IMPORTED } }))
    const updateSettings = vi.fn()
    await applyImportPlan(makeStore(updateSettings), emptyPlan(), {}, options)
    expect(updateSettings).toHaveBeenCalledWith(IMPORTED)
    expect(route).toHaveBeenCalledOnce()
    expect(route.mock.calls[0]).toEqual([
      FILL_ID,
      { imported: IMPORTED, current: DEFAULTS, defaults: DEFAULTS }
    ])
  })

  it.each([
    ['drops a field', { fill: { theme: 'dark' } }],
    ['adds a field', { fill: { ...IMPORTED, injected: true } }],
    ['changes a value', { fill: { theme: 'dark', fontSize: 99 } }]
  ])('writes the installed selection when the service %s', async (_name, answer) => {
    activeServiceIds.add(FILL_ID)
    route.mockReturnValue(answer)
    const updateSettings = vi.fn()
    await applyImportPlan(makeStore(updateSettings), emptyPlan(), {}, options)
    expect(updateSettings).toHaveBeenCalledWith(IMPORTED)
    expect(route).toHaveBeenCalledOnce()
  })

  it('writes the installed selection once when the service fails', async () => {
    activeServiceIds.add(FILL_ID)
    route.mockRejectedValue(new Error('worker crashed'))
    const updateSettings = vi.fn()
    await applyImportPlan(makeStore(updateSettings), emptyPlan(), {}, options)
    expect(updateSettings).toHaveBeenCalledWith(IMPORTED)
    expect(route).toHaveBeenCalledOnce()
  })
})
