import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parsePluginManifest } from '../../shared/plugins/plugin-manifest'
import { authorizeSource } from './plugin-source-identity'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import { PluginOwnerApprovalBroker } from './plugin-owner-approvals'
import { sessionsOwner } from './plugin-sessions-owner'
import { PluginWorkflows } from './plugin-workflows'
import type { WorkspacesPort } from './plugin-workspaces'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeProbePlugin(
  pluginKey: string,
  projectScopes: string[],
  generation = 'gen-1',
  contracts: Record<string, number> = {}
): ValidDiscoveredPlugin {
  const [publisher, id] = pluginKey.split('.')
  const parsed = parsePluginManifest({
    manifestVersion: 1,
    pluginApi: 2,
    publisher,
    id,
    name: 'Workspace Scope Probe',
    version: '1.0.0',
    engines: { quirky: '>=1.0.0' },
    main: 'worker.mjs',
    requires: {
      commands: 1,
      invocation: 1,
      projects: 1,
      workspaces: 1,
      sessions: 1,
      executionLeases: 1,
      ownerApprovals: 1,
      ...contracts
    },
    capabilities: [
      { kind: 'projects:read' },
      { kind: 'workspaces:manage' },
      { kind: 'sessions:manage' },
      { kind: 'executionLeases:own' },
      { kind: 'ownerApprovals:request' }
    ],
    contributes: {
      commands: [{ id: 'probe.run', title: 'Probe' }]
    }
  })
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  const authorized = authorizeSource(
    {
      pluginKey,
      manifest: parsed.manifest,
      rootDir: '/tmp/probe',
      generation,
      contentHash: 'b'.repeat(64),
      consentFingerprint: 'd'.repeat(64),
      isDev: false
    },
    'installed',
    {
      projectId: projectScopes[0],
      projectGrants: { [pluginKey]: projectScopes }
    }
  )
  if ('error' in authorized) {
    throw new Error(authorized.error)
  }
  return authorized
}

function fakeWorkspacesPort(): WorkspacesPort {
  const files = new Map<string, string>()
  return {
    async createWorktree(_pk, params) {
      return {
        status: 'created',
        workspaceId: `wt-${params.branch}`,
        hostId: params.hostId ?? 'local',
        branch: params.branch,
        path: `/tmp/${params.branch}`
      }
    },
    async removeWorktree() {
      return { status: 'removed' }
    },
    async createBareWorktree(_pk, params) {
      return {
        status: 'created',
        workspaceId: `repo-1::/tmp/${params.branch}`,
        hostId: 'local',
        branch: params.branch,
        path: `/tmp/${params.branch}`
      }
    },
    async discardPreview() {
      return { status: 'refused', code: 'not_owned', reason: 'missing' }
    },
    async discardWorktree() {
      return { status: 'discarded', branchKept: null }
    },
    async createFolder(pk, params) {
      const wsId = `${pk}:folder:${params.name}`
      const createdFiles: string[] = []
      for (const file of params.seedFiles ?? []) {
        files.set(`${wsId}::${file.relativePath}`, file.content)
        createdFiles.push(file.relativePath)
      }
      return {
        status: 'created',
        workspaceId: wsId,
        hostId: 'local',
        path: `/tmp/${params.name}`,
        createdFiles
      }
    },
    async deleteFolder() {
      return { status: 'deleted' }
    },
    async inspect() {
      return {
        exists: true,
        kind: 'git',
        reachable: true,
        branch: 'main',
        headOid: 'a'.repeat(40),
        dirty: false,
        dirtyPaths: [],
        unpushedCommits: 0,
        merged: true,
        activeSessions: 0
      }
    },
    async readFile(_pk, params) {
      const content = files.get(`${params.workspaceId}::${params.relativePath}`)
      return content === undefined
        ? { found: false }
        : { found: true, content, sha256: 'b'.repeat(64) }
    },
    async writeFile(_pk, params) {
      files.set(`${params.workspaceId}::${params.relativePath}`, params.content)
      return { status: 'written', sha256: 'c'.repeat(64) }
    },
    async copyFile(_pk, params) {
      const content = files.get(`${params.fromWorkspaceId}::${params.fromRelativePath}`)
      if (content === undefined) {
        return { status: 'refused', code: 'not_found', reason: 'missing' }
      }
      files.set(`${params.toWorkspaceId}::${params.toRelativePath}`, content)
      return { status: 'copied', bytes: content.length, sha256: 'd'.repeat(64) }
    }
  }
}

function fakeSessions(profileDirectory: string) {
  // SAFETY: the owner reads only these store members on the paths under test.
  const store = {
    getSettings: () => ({ disabledTuiAgents: [] }),
    getFolderWorkspaces: () => []
  } as never
  // SAFETY: the injected host replaces every runtime use.
  const runtime = {} as never
  return sessionsOwner(store, runtime, profileDirectory, {
    call: async () => ({
      ok: true,
      result: {
        outcome: { kind: 'structured', sessionId: 'chat-1', handle: 'tab-1' },
        worktreeId: 'wt-1',
        receipt: { mode: 'structured', preferred: 'structured', reason: 'requested', detail: '.' }
      }
    }),
    chats: async () => [],
    unservedReason: async () => null,
    paneHandle: () => null,
    isAsleep: () => false,
    renameChat: async () => {},
    stopChat: async () => {},
    launchOutcome: async () => ({ status: 'unknown' })
  })
}

describe('Generic workspaces@1, sessions@1, executionLeases@1 and ownerApprovals@1 host contracts', () => {
  it('enforces project scoping, path traversal rejection, lease exclusivity, non-expansion, worker caps, and generation revocation', async () => {
    const profileDir = mkdtempSync(join(tmpdir(), 'quirky-ws-contracts-'))
    tempDirs.push(profileDir)
    let now = 1_000
    const leases = new PluginExecutionLeaseRegistry(() => now)
    const approvals = new PluginOwnerApprovalBroker(() => now)
    const workflows = new PluginWorkflows(
      profileDir,
      undefined,
      async () => null,
      () => true,
      async () => {},
      async () => ({
        projects: [{ id: 'p1', displayName: 'P1', sourceRepoIds: ['r1'] }],
        repos: [{ id: 'r1', projectGroupId: null }],
        groups: [],
        folders: [],
        worktrees: [
          { id: 'wt-1', repoId: 'r1', projectId: 'p1' },
          { id: 'wt-2', repoId: 'r1', projectId: 'p1' }
        ]
      }),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        workspaces: fakeWorkspacesPort(),
        sessions: fakeSessions(profileDir),
        executionLeases: leases,
        ownerApprovals: approvals
      }
    )

    const pluginA = makeProbePlugin('lab.probe-a', ['project:p1'], 'gen-a1')
    const pluginB = makeProbePlugin('lab.probe-b', ['project:p1'], 'gen-b1')
    workflows.reconcile([pluginA, pluginB])
    const callA = workflows.bind(pluginA)
    const callB = workflows.bind(pluginB)

    // Unapproved project or path traversal must be rejected.
    await expect(
      callA('workspaces.inspect', { projectKey: 'project:other', workspaceId: 'wt-1' })
    ).rejects.toThrow('scope_denied')
    await expect(
      callA('workspaces.readFile', {
        projectKey: 'project:p1',
        workspaceId: 'wt-1',
        relativePath: '../secret.txt'
      })
    ).rejects.toThrow()

    // Acquire exclusive restricted lease on wt-1 with maxConcurrentWorkers = 1.
    expect(
      await callA('executionLeases.acquire', {
        operationId: 'op-lease-1',
        projectKey: 'project:p1',
        leaseId: 'lease-1',
        allowedWorkspaceIds: ['wt-1'],
        maxConcurrentWorkers: 1,
        ttlMs: 30_000,
        allowExpansion: false
      })
    ).toMatchObject({ status: 'acquired', lease: { leaseId: 'lease-1', allowExpansion: false } })

    // Competing plugin cannot claim wt-1 while lease-1 is active.
    expect(
      await callB('executionLeases.acquire', {
        operationId: 'op-lease-b',
        projectKey: 'project:p1',
        leaseId: 'lease-b',
        allowedWorkspaceIds: ['wt-1'],
        maxConcurrentWorkers: 1,
        ttlMs: 30_000,
        allowExpansion: false
      })
    ).toMatchObject({ status: 'refused', code: 'workspace_claimed' })

    // Restricted lease rejects workspace expansion.
    expect(
      await callA('executionLeases.update', {
        projectKey: 'project:p1',
        leaseId: 'lease-1',
        allowedWorkspaceIds: ['wt-1', 'wt-2'],
        maxConcurrentWorkers: 1,
        ttlMs: 30_000
      })
    ).toMatchObject({ status: 'refused', code: 'expansion_forbidden' })

    // Session launch outside lease workspace is refused.
    expect(
      await callA('sessions.launch', {
        operationId: 'op-s0',
        projectKey: 'project:p1',
        workspaceId: 'wt-2',
        agent: 'claude',
        leaseId: 'lease-1'
      })
    ).toMatchObject({ status: 'refused', code: 'lease_denied' })

    // First worker starts inside lease; second worker hits maxConcurrentWorkers = 1.
    const started = (await callA('sessions.launch', {
      operationId: 'op-s1',
      projectKey: 'project:p1',
      workspaceId: 'wt-1',
      agent: 'claude',
      leaseId: 'lease-1'
    })) as { status: string; sessionId: string }
    expect(started.status).toBe('started')
    expect(
      await callA('sessions.launch', {
        operationId: 'op-s2',
        projectKey: 'project:p1',
        workspaceId: 'wt-1',
        agent: 'claude',
        leaseId: 'lease-1'
      })
    ).toMatchObject({ status: 'refused', code: 'worker_cap_reached' })

    // Stopping first worker frees capacity; revoking pluginA clears its lease so pluginB can claim wt-1.
    await callA('sessions.stop', {
      operationId: 'op-stop-1',
      projectKey: 'project:p1',
      sessionId: started.sessionId
    })
    workflows.reconcile([pluginB])
    expect(
      await callB('executionLeases.acquire', {
        operationId: 'op-lease-b2',
        projectKey: 'project:p1',
        leaseId: 'lease-b',
        allowedWorkspaceIds: ['wt-1'],
        maxConcurrentWorkers: 1,
        ttlMs: 30_000,
        allowExpansion: false
      })
    ).toMatchObject({ status: 'acquired' })

    // Owner approvals: idempotent submit, exactly-once resolution, resumable changes cursor.
    const firstSubmit = await callB('ownerApprovals.submit', {
      operationId: 'op-oa-1',
      projectKey: 'project:p1',
      correlationId: 'corr-1',
      question: 'Ship release?',
      options: [{ id: 'ship', label: 'Ship' }],
      floor: 'irreversible'
    })
    expect(firstSubmit).toMatchObject({ status: 'pending', correlationId: 'corr-1' })
    expect(
      await callB('ownerApprovals.submit', {
        operationId: 'op-oa-1',
        projectKey: 'project:p1',
        correlationId: 'corr-1',
        question: 'Ship release?'
      })
    ).toMatchObject({ status: 'already_submitted', correlationId: 'corr-1' })

    now += 500
    expect(
      approvals.resolve({
        pluginKey: 'lab.probe-b',
        projectKey: 'project:p1',
        correlationId: 'corr-1',
        optionId: 'ship',
        actor: 'phone'
      }).ok
    ).toBe(true)
    // Duplicate answer must be rejected.
    expect(
      approvals.resolve({
        pluginKey: 'lab.probe-b',
        projectKey: 'project:p1',
        correlationId: 'corr-1',
        optionId: 'ship',
        actor: 'desktop'
      })
    ).toEqual({ ok: false, reason: 'already_resolved' })

    const page = (await callB('ownerApprovals.changes', {
      projectKey: 'project:p1'
    })) as {
      items: { correlationId: string; optionId: string | null; actor: string | null }[]
      cursor: string
    }
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      correlationId: 'corr-1',
      optionId: 'ship',
      actor: 'phone'
    })
    expect(
      await callB('ownerApprovals.changes', {
        projectKey: 'project:p1',
        cursor: page.cursor
      })
    ).toMatchObject({ items: [], cursor: page.cursor })

    workflows.close()
  })

  it('serves discard only to a plugin that declared it, for the repositories of its project', async () => {
    const profileDir = mkdtempSync(join(tmpdir(), 'quirky-wd-test-'))
    tempDirs.push(profileDir)
    const workflows = new PluginWorkflows(
      profileDir,
      undefined,
      async () => null,
      () => true,
      async () => {},
      async () => ({
        projects: [{ id: 'p1', displayName: 'P1', sourceRepoIds: ['r1'] }],
        repos: [
          { id: 'r1', projectGroupId: null },
          { id: 'r2', projectGroupId: null }
        ],
        groups: [],
        folders: [],
        worktrees: []
      }),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        workspaces: fakeWorkspacesPort(),
        sessions: fakeSessions(profileDir),
        executionLeases: new PluginExecutionLeaseRegistry(),
        ownerApprovals: new PluginOwnerApprovalBroker()
      }
    )
    const without = makeProbePlugin('lab.probe-a', ['project:p1'])
    const declared = makeProbePlugin('lab.probe-b', ['project:p1'], 'gen-1', {
      'workspaces.discard': 1
    })
    workflows.reconcile([without, declared])
    const discard = (plugin: ValidDiscoveredPlugin, workspaceId: string) =>
      workflows.bind(plugin)('workspaces.discardWorktree', {
        operationId: 'op-1',
        projectKey: 'project:p1',
        workspaceId,
        expectedHeadOid: 'a'.repeat(40),
        expectedChangeDigest: 'b'.repeat(64),
        deleteBranch: false
      })

    await expect(discard(without, 'r1::/tmp/trial')).rejects.toThrow('unsupported_contract')
    await expect(discard(declared, 'r2::/tmp/trial')).rejects.toThrow('scope_denied')
    // The catalog no longer lists a worktree that a discard before a crash removed.
    await expect(discard(declared, 'r1::/tmp/trial')).resolves.toEqual({
      status: 'discarded',
      branchKept: null
    })
    workflows.close()
  })
})
