import type { Context } from '@quirky/plugin-sdk'
import { describe, expect, it, vi } from 'vitest'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { readTestMetadataFacts } from '../domain/workspace-test-metadata'
import { readScopeTestMetadata } from '../providers/test-metadata-provider'
import { WorkstreamsDb } from '../store/workstreams-db'

function factsFrom(files: Record<string, string>) {
  return readTestMetadataFacts(async (path) => files[path] ?? null)
}

describe('readTestMetadataFacts', () => {
  it('ignores the npm placeholder script and commented or unrelated pytest text', async () => {
    const facts = await factsFrom({
      'package.json': JSON.stringify({
        scripts: { test: 'echo "Error: no test specified" && exit 1' }
      }),
      'pnpm-lock.yaml': '',
      'pyproject.toml': '[project]\ndependencies = ["pytest-cov"]\n# [tool.pytest.ini_options]\n',
      'setup.cfg': '[metadata]\nname = api\n'
    })
    expect(facts).toEqual({
      node: { hasTestScript: false, packageManager: null },
      python: { pytestConfiguredIn: [] },
      cargo: null,
      lockfiles: [],
      unreadable: []
    })
  })

  it.each([
    ['pytest.ini', ''],
    ['setup.cfg', '[tool:pytest]\n'],
    ['tox.ini', '[tox]\n\n[pytest]\n'],
    ['pyproject.toml', '[dependency-groups]\ndev = ["ruff", "pytest>=8"]\n'],
    ['pyproject.toml', '[tool.poetry.group.dev.dependencies]\npytest = "^8.0"\n']
  ])('finds pytest in %s: %j', async (file, text) => {
    expect((await factsFrom({ [file]: text })).python).toEqual({ pytestConfiguredIn: [file] })
  })

  it('reports files it cannot parse or read instead of calling them absent', async () => {
    const facts = await readTestMetadataFacts(async (path) => {
      if (path === 'pytest.ini') {
        throw new Error('EACCES')
      }
      return path === 'package.json' ? '{ "scripts": ' : null
    })
    expect(facts.unreadable).toEqual(['package.json', 'pytest.ini'])
  })
})

describe('scope.testMetadata', () => {
  async function setup(readProjectKeys: string[] | undefined, exists = true) {
    const db = new WorkstreamsDb(':memory:')
    const created = await new WorkstreamLifecycle(db, {}).create({
      operationId: 'create',
      projectKey: 'project:p1',
      name: 'Mixed',
      launchOrchestrator: false,
      attachedWorkspaces: [
        { workspaceId: 'near', hostId: 'local', label: 'near', isFolder: false, repoId: 'r1' },
        { workspaceId: 'other', hostId: 'local', label: 'other', isFolder: false, repoId: 'r2' },
        { workspaceId: 'far', hostId: 'peer-1', label: 'far', isFolder: false, repoId: 'r1' }
      ]
    })
    if (created.status !== 'created') {
      throw new Error(created.reason)
    }
    const readFile = vi.fn<Context['workspaces']['readFile']>(async () => ({ found: false }))
    // SAFETY: the provider uses only these host capabilities.
    const context = {
      invocation: {
        kind: 'plugin',
        subject: 'quirky.pipelines',
        projectKeys: ['project:p1'],
        ...(readProjectKeys ? { readProjectKeys } : {})
      },
      projects: {
        catalog: async () => ({
          approved: ['project:p1', 'project:p2'],
          projects: [
            { id: 'p1', displayName: 'One', sourceRepoIds: ['r1'] },
            { id: 'p2', displayName: 'Two', sourceRepoIds: ['r2'] }
          ],
          folders: [],
          worktrees: [
            { id: 'near', repoId: 'r1', projectId: 'p1' },
            { id: 'other', repoId: 'r2', projectId: 'p2' }
          ]
        })
      },
      workspaces: { readFile, inspect: async () => ({ exists, reachable: true }) }
    } as unknown as Context
    return {
      readFile,
      member: (label: string) =>
        readScopeTestMetadata(context, db, 'project:p1', {
          target: {
            kind: 'member',
            scopeId: created.workstream.id,
            memberKey: created.workstream.members.find((m) => m.label === label)!.memberKey
          }
        }),
      workspace: (workspaceId: string) =>
        readScopeTestMetadata(context, db, 'project:p1', {
          target: { kind: 'workspace', workspaceId }
        })
    }
  }

  it('refuses a member on another host rather than reading this one', async () => {
    const f = await setup(undefined)
    expect(await f.member('far')).toEqual({ status: 'unavailable', reason: 'peer_unsupported' })
    expect(f.readFile).not.toHaveBeenCalled()
    expect(await f.member('near')).toMatchObject({ status: 'read' })
  })

  it('reads another project only through a member the caller may read', async () => {
    const denied = { status: 'unavailable', reason: 'scope_denied' }
    const limited = await setup(['project:p1'])
    expect(await limited.member('other')).toEqual(denied)
    expect(await limited.workspace('worktree:other')).toEqual(denied)
    expect(limited.readFile).not.toHaveBeenCalled()

    const granted = await setup(['project:p1', 'project:p2'])
    expect(await granted.member('other')).toMatchObject({ status: 'read' })
    expect(await granted.workspace('worktree:other')).toEqual(denied)
  })

  it('does not report a deleted workspace as a project without tests', async () => {
    const f = await setup(undefined, false)
    expect(await f.member('near')).toEqual({ status: 'unavailable', reason: 'unreachable' })
  })
})
