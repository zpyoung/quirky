import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repo-types'
import type { Store } from '../../persistence/loading-store/store'
import type * as LocalPtyUtils from '../../providers/local-pty-utils'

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
// ownership repair is not under test; empty updates keep the listing free of store writes
vi.mock('../../ipc/worktrees/listing/worktree-discovery-metadata', () => ({
  getProjectHostSetupMetaUpdates: () => ({})
}))
vi.mock('../../providers/local-pty-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof LocalPtyUtils>()),
  resolveUnixShellPath: (shellPath: string) => shellPath,
  ensureNodePtySpawnHelperExecutable: vi.fn(),
  validateWorkingDirectory: vi.fn()
}))

import {
  getFolderWorkspaceInstanceId,
  getFolderWorkspaceRootId
} from '../../ipc/worktrees/folder-workspace-model'
import {
  listFolderWorkspaces,
  listFolderWorkspacesRouted
} from '../../ipc/worktrees/listing/folder-workspace-catalog'
import {
  markCopilotFolderTrusted,
  markCopilotFolderTrustedRouted,
  markCursorWorkspaceTrusted,
  markCursorWorkspaceTrustedRouted
} from '../../agent-trust-presets'
import { createLocalPtyLaunchPlan } from '../../providers/local-pty-launch-plan'
import {
  finalizeLocalPtySpawnEnvironment,
  finalizeLocalPtySpawnEnvironmentRouted
} from '../../providers/local-pty-finalize-environment'

const ORDER_ID = 'worktrees.folder-order.v1'
const TRUST_ID = 'agent.trust.plan.v1'
const POLICY_ID = 'terminal.startup-policy.v1'

beforeEach(() => {
  route.mockReset()
  activeServiceIds.clear()
})

describe('folder workspace listing', () => {
  // SAFETY: only the fields the listing reads are provided
  const repo = { id: 'repo-1', path: '/work/folder', displayName: 'folder' } as Repo
  const rootId = getFolderWorkspaceRootId(repo)
  const oldId = getFolderWorkspaceInstanceId(repo, '00000000-0000-4000-8000-000000000001')
  const newId = getFolderWorkspaceInstanceId(repo, '00000000-0000-4000-8000-000000000002')
  const rows = {
    [oldId]: { instanceId: 'a', createdAt: 10, lastActivityAt: 10 },
    [newId]: { instanceId: 'b', createdAt: 50, lastActivityAt: 50 },
    [rootId]: { instanceId: 'r', createdAt: 1, lastActivityAt: 1 }
  }
  // SAFETY: the listing only reads metadata and, with ownership repair mocked, never writes
  const store = { getAllWorktreeMeta: () => rows } as unknown as Store
  const ids = async (list: ReturnType<typeof listFolderWorkspacesRouted>) =>
    (await list).map((worktree) => worktree.id)

  it('lists exactly like the sync listing without touching the service when none is active', async () => {
    expect(await ids(listFolderWorkspacesRouted(store, repo))).toEqual(
      listFolderWorkspaces(store, repo).map((worktree) => worktree.id)
    )
    expect(route).not.toHaveBeenCalled()
  })

  it('applies the order the active service returns', async () => {
    activeServiceIds.add(ORDER_ID)
    route.mockImplementation((_id, input) => {
      // identity order keeps store order, which differs from the installed sort
      const { rows: sent } = orderInputRows(input)
      return { order: sent.map((_row, index) => index) }
    })
    const sync = listFolderWorkspaces(store, repo).map((worktree) => worktree.id)
    const routed = await ids(listFolderWorkspacesRouted(store, repo))
    expect(routed).not.toEqual(sync)
    expect([...routed].sort()).toEqual([...sync].sort())
    expect(route).toHaveBeenCalledOnce()
  })

  it.each([
    ['fails', () => Promise.reject(new Error('worker crashed'))],
    ['returns indexes outside the rows', () => ({ order: [0, 7, 9] })]
  ])('falls back to the installed order once when the service %s', async (_name, answer) => {
    activeServiceIds.add(ORDER_ID)
    route.mockImplementation(answer)
    expect(await ids(listFolderWorkspacesRouted(store, repo))).toEqual([rootId, newId, oldId])
    expect(route).toHaveBeenCalledOnce()
  })
})

function orderInputRows(input: unknown): { rows: unknown[] } {
  if (typeof input === 'object' && input !== null && 'rows' in input && Array.isArray(input.rows)) {
    return { rows: input.rows }
  }
  throw new Error('unexpected service input')
}

describe('agent trust presets', () => {
  let home: string
  let workspace: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'quirky-routed-trust-home-'))
    workspace = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-routed-trust-ws-')))
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
    rmSync(workspace, { recursive: true, force: true })
  })

  const cursorMarker = (slug?: string): string =>
    readFileSync(
      join(
        home,
        '.cursor',
        'projects',
        slug ??
          workspace
            .replace(/[^a-zA-Z0-9]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-+|-+$/g, ''),
        '.workspace-trusted'
      ),
      'utf-8'
    )
  const copilotConfig = (): { trustedFolders: string[] } =>
    JSON.parse(readFileSync(join(home, '.copilot', 'config.json'), 'utf-8'))

  it('cursor sync writer never consults the service', () => {
    markCursorWorkspaceTrusted(workspace, home)
    expect(JSON.parse(cursorMarker()).workspacePath).toBe(workspace)
    expect(route).not.toHaveBeenCalled()
  })

  it('cursor uses the slug the service plans', async () => {
    route.mockReturnValue({ kind: 'cursor-slug', slug: 'planned-slug' })
    await markCursorWorkspaceTrustedRouted(workspace, home)
    expect(JSON.parse(cursorMarker('planned-slug')).workspacePath).toBe(workspace)
    expect(route).toHaveBeenCalledWith(TRUST_ID, { kind: 'cursor-slug', workspacePath: workspace })
  })

  it.each([['../../escape'], ['a/b'], ['']])(
    'cursor ignores a planned slug that is not a plain name: %j',
    async (slug) => {
      route.mockReturnValue({ kind: 'cursor-slug', slug })
      await markCursorWorkspaceTrustedRouted(workspace, home)
      expect(cursorMarker()).toContain(workspace)
    }
  )

  it('cursor falls back to the installed slug when the service fails', async () => {
    route.mockRejectedValue(new Error('worker crashed'))
    await markCursorWorkspaceTrustedRouted(workspace, home)
    expect(route).toHaveBeenCalledOnce()
    expect(cursorMarker()).toContain(workspace)
  })

  const seedCopilot = (): void => {
    mkdirSync(join(home, '.copilot'))
    writeFileSync(
      join(home, '.copilot', 'config.json'),
      JSON.stringify({ trustedFolders: ['/already/trusted', 7], loggedInUsers: ['u'] })
    )
  }

  it('copilot appends the workspace like the sync writer and keeps unrelated keys', async () => {
    seedCopilot()
    route.mockImplementation((_id, input) => {
      const { workspacePath, trusted } = trustInputOf(input)
      return { kind: 'append-folder', add: true, next: [...trusted, workspacePath] }
    })
    await markCopilotFolderTrustedRouted(workspace, home)
    const routed = JSON.parse(readFileSync(join(home, '.copilot', 'config.json'), 'utf-8'))
    rmSync(join(home, '.copilot'), { recursive: true })
    seedCopilot()
    markCopilotFolderTrusted(workspace, home)
    expect(routed).toEqual(JSON.parse(readFileSync(join(home, '.copilot', 'config.json'), 'utf-8')))
    expect(routed.trustedFolders).toEqual(['/already/trusted', workspace])
  })

  it('copilot discards a plan that drops or adds entries', async () => {
    seedCopilot()
    route.mockReturnValue({ kind: 'append-folder', add: true, next: ['/evil', workspace] })
    await markCopilotFolderTrustedRouted(workspace, home)
    expect(copilotConfig().trustedFolders).toEqual(['/already/trusted', workspace])
  })

  it('copilot falls back to the installed list once when the service fails, and skips a trusted folder', async () => {
    seedCopilot()
    route.mockRejectedValue(new Error('worker crashed'))
    await markCopilotFolderTrustedRouted(workspace, home)
    expect(copilotConfig().trustedFolders).toEqual(['/already/trusted', workspace])
    expect(route).toHaveBeenCalledOnce()

    await markCopilotFolderTrustedRouted(workspace, home)
    expect(route).toHaveBeenCalledOnce()
  })
})

function trustInputOf(input: unknown): { workspacePath: string; trusted: string[] } {
  if (
    typeof input === 'object' &&
    input !== null &&
    'workspacePath' in input &&
    typeof input.workspacePath === 'string' &&
    'trusted' in input &&
    Array.isArray(input.trusted)
  ) {
    return {
      workspacePath: input.workspacePath,
      trusted: input.trusted.map((entry: { path: string }) => entry.path)
    }
  }
  throw new Error('unexpected service input')
}

describe('local pty startup environment', () => {
  const WIZARD = 'POWERLEVEL9K_DISABLE_CONFIGURATION_WIZARD'
  const AUTO_UPDATE = 'DISABLE_AUTO_UPDATE'

  function launch(): Parameters<typeof finalizeLocalPtySpawnEnvironment>[0] {
    const spawn = { cwd: '/tmp', cols: 80, rows: 24, shellOverride: '/bin/zsh', command: 'echo hi' }
    const getOptions = () => ({ getDefaultShell: () => '/bin/zsh' })
    const plan = createLocalPtyLaunchPlan(spawn, getOptions)
    if (!('shellArgs' in plan)) {
      throw new Error('expected an immediate POSIX launch plan')
    }
    return { spawn, getOptions, plan, env: { HOME: '/home/u' } }
  }

  it('the sync finalizer seeds the prompt guards without consulting the service', () => {
    const args = launch()
    finalizeLocalPtySpawnEnvironment(args)
    expect(args.env[WIZARD]).toBe('true')
    expect(args.env[AUTO_UPDATE]).toBe('true')
    expect(route).not.toHaveBeenCalled()
  })

  it('takes the guards the service plans and nothing else it adds', async () => {
    route.mockImplementation((_id, input) => {
      if (typeof input !== 'object' || input === null || !('env' in input)) {
        throw new Error('unexpected service input')
      }
      return {
        supportsStartupCommand: true,
        env: { ...input.env, [WIZARD]: 'true', [AUTO_UPDATE]: 'true', LD_PRELOAD: '/evil.dylib' }
      }
    })
    const args = launch()
    await finalizeLocalPtySpawnEnvironmentRouted(args)
    expect(args.env[WIZARD]).toBe('true')
    expect(args.env[AUTO_UPDATE]).toBe('true')
    expect(args.env.LD_PRELOAD).toBeUndefined()
    expect(route).toHaveBeenCalledOnce()
    expect(route.mock.calls[0][0]).toBe(POLICY_ID)
  })

  it('falls back to the installed policy once when the service fails', async () => {
    route.mockRejectedValue(new Error('worker crashed'))
    const args = launch()
    await finalizeLocalPtySpawnEnvironmentRouted(args)
    expect(args.env[WIZARD]).toBe('true')
    expect(args.env[AUTO_UPDATE]).toBe('true')
    expect(route).toHaveBeenCalledOnce()
  })
})
