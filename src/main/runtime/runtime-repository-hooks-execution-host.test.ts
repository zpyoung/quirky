import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repo-types'
import { hydrateRepo } from '../persistence/tracking-repos/repo-hydration'

const mocks = vi.hoisted(() => ({
  hasHooks: vi.fn(),
  inspectHooks: vi.fn(),
  loadHooks: vi.fn(),
  effectiveHooks: vi.fn(),
  localRead: vi.fn(),
  localWrite: vi.fn(),
  localFileRead: vi.fn(),
  localStat: vi.fn()
}))
vi.mock('../hooks', () => ({
  hasHooksFile: mocks.hasHooks,
  loadHooks: mocks.loadHooks,
  getEffectiveHooks: mocks.effectiveHooks,
  hasUnrecognizedQuirkyYamlKeys: () => false,
  parseQuirkyYaml: () => ({ issueCommand: 'shared' })
}))
vi.mock('../workspace-hook-inspection', () => ({
  inspectWorkspaceHooks: mocks.inspectHooks
}))
vi.mock('../issue-command-file', () => ({
  readIssueCommand: mocks.localRead,
  readIssueCommandWithTrust: mocks.localRead,
  writeIssueCommand: mocks.localWrite
}))
vi.mock('node:fs/promises', () => ({
  readFile: mocks.localFileRead,
  stat: mocks.localStat
}))
vi.mock('../../shared/setup-script-imports', () => ({
  inspectSetupScriptImportCandidates: async (
    read: (path: string) => Promise<unknown>,
    options?: { fileExists: (path: string) => Promise<boolean> }
  ) => {
    await read('setup.sh')
    await options?.fileExists('package.json')
    return []
  }
}))
vi.mock('../effective-hook-config', () => ({
  getEffectiveSetupRunPolicy: () => 'manual',
  getDefaultTabCommandTrustContent: () => undefined
}))
import { RuntimeRepositoryHooksCommands } from './runtime-repository-hooks-commands'
import { RuntimeRepositoryIssueCommand } from './runtime-repository-issue-command'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.localRead.mockResolvedValue({ localContent: 'wrong host' })
  mocks.localWrite.mockResolvedValue(undefined)
  mocks.localFileRead.mockResolvedValue('wrong host')
  mocks.localStat.mockResolvedValue({ isDirectory: () => false })
  mocks.hasHooks.mockReturnValue(false)
  mocks.inspectHooks.mockResolvedValue({
    status: 'ok',
    hasHooks: false,
    hooks: null,
    mayNeedUpdate: false
  })
})

const owners = [
  { label: 'legacy SSH', fields: { connectionId: 'host-a' }, target: 'host-a' },
  { label: 'canonical SSH', fields: { executionHostId: 'ssh:host-a' }, target: 'host-a' },
  {
    label: 'canonical SSH over stale legacy target',
    fields: { executionHostId: 'ssh:host-a', connectionId: 'stale' },
    target: 'host-a'
  },
  { label: 'local', fields: {}, target: null },
  {
    label: 'explicit local over stale legacy target',
    fields: { executionHostId: 'local', connectionId: 'stale' },
    target: null
  },
  { label: 'own-store runtime stamp', fields: { executionHostId: 'runtime:env' }, target: null },
  {
    label: 'runtime stamp with nested legacy target',
    fields: { executionHostId: 'runtime:env', connectionId: 'nested' },
    target: null
  }
] as const satisfies readonly {
  label: string
  fields: Pick<Repo, 'connectionId' | 'executionHostId'>
  target: string | null
}[]

function makeRepo(fields: Pick<Repo, 'connectionId' | 'executionHostId'>): Repo {
  return hydrateRepo(
    {
      id: 'repo',
      path: '/remote/fixture',
      displayName: 'fixture',
      badgeColor: '#000',
      addedAt: 0,
      ...fields
    },
    new Map()
  )
}

function commandsFor(repo: Repo) {
  return {
    hooks: new RuntimeRepositoryHooksCommands({ resolveRepo: async () => repo }),
    issue: new RuntimeRepositoryIssueCommand({
      resolveRepo: async () => repo,
      getLocalGitArgs: () => []
    })
  }
}

const localCalls = [
  mocks.hasHooks,
  mocks.inspectHooks,
  mocks.localRead,
  mocks.localWrite,
  mocks.localFileRead,
  mocks.localStat,
  mocks.effectiveHooks
]

// Why: this process serves no SSH filesystem, so an SSH owner is neither read remotely nor locally.
function expectRoute(target: string | null): void {
  if (target) {
    for (const method of localCalls) {
      expect(method).not.toHaveBeenCalled()
    }
  } else {
    expect(localCalls.some((method) => method.mock.calls.length > 0)).toBe(true)
  }
}

describe.each(owners)('runtime hooks: $label', ({ fields, target }) => {
  it.each(['get', 'check', 'inspect', 'read', 'write'] as const)(
    'routes %s to the stored owner',
    async (method) => {
      const repo = makeRepo(fields)
      const { hooks, issue } = commandsFor(repo)
      if (method === 'get') {
        await hooks.getRepoHooks(repo.id)
      } else if (method === 'check') {
        await hooks.checkRepoHooks(repo.id)
      } else if (method === 'inspect') {
        await hooks.inspectRepoSetupScriptImports(repo.id)
      } else if (method === 'read') {
        await issue.read(repo.id)
      } else if (target) {
        await expect(issue.write(repo.id, 'save')).rejects.toThrow('Remote filesystem unavailable')
      } else {
        await issue.write(repo.id, 'save')
      }
      expectRoute(target)
    }
  )
})

it('keeps folder repositories out of every hook operation', async () => {
  const repo = { ...makeRepo({ executionHostId: 'ssh:host-a' }), kind: 'folder' as const }
  const { hooks, issue } = commandsFor(repo)
  await hooks.checkRepoHooks(repo.id)
  await hooks.inspectRepoSetupScriptImports(repo.id)
  await issue.read(repo.id)
  await issue.write(repo.id, 'save')
  for (const method of localCalls) {
    expect(method).not.toHaveBeenCalled()
  }
})
