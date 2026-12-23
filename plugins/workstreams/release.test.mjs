import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { preparePlugin } from '@quirky/plugin-sdk/test'

const { path, hash } = JSON.parse(readFileSync('release.json', 'utf8'))
const manifest = JSON.parse(readFileSync(join(path, 'quirky-plugin.json'), 'utf8'))

test('packed quirky.workstreams bundle prepares cleanly and serves scoped CRUD and providers', async (t) => {
  const commands = [
    ...manifest.contributes.commands.map((c) => c.id),
    ...(manifest.contributes.provides ?? []).map((p) => p.handler)
  ]
  const dir = mkdtempSync(join(tmpdir(), 'ws-release-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mod = await import(pathToFileURL(join(path, manifest.main)).href)
  const invoke = await preparePlugin(mod.default, commands)
  const projectKey = 'project:release-check'
  const ctx = {
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] },
    projects: {
      catalog: async () => ({
        approved: [projectKey],
        projects: [{ id: 'release-check', displayName: 'Release Check', sourceRepoIds: [] }],
        repos: [],
        groups: [],
        folders: [],
        worktrees: [],
        detached: []
      })
    },
    profile: { directory: async () => ({ path: dir, generation: hash }) },
    availability: { check: async () => ({ available: false, reason: 'not_enabled' }) }
  }

  const projects = await invoke('panel.projects', ctx, {})
  assert.equal(projects.projects.length, 1)

  const created = await invoke('panel.action', ctx, {
    projectKey,
    action: 'workstream.create',
    payload: { name: 'Release Smoke', goal: 'Verify standalone pack' }
  })
  assert.equal(created.status, 'created')

  const overview = await invoke('panel.read', ctx, { projectKey, view: 'overview' })
  assert.equal(overview.active.length, 1)
  assert.equal(overview.active[0].name, 'Release Smoke')

  // Unapproved project must be denied.
  await assert.rejects(
    invoke('panel.read', ctx, { projectKey: 'project:denied', view: 'overview' }),
    /scope_denied/
  )

  const launches = []
  const providerContext = (consumer, name) => ({
    ...ctx,
    invocation: {
      kind: 'plugin',
      subject: consumer,
      authority: `authority:${consumer}`,
      projectKeys: [projectKey]
    },
    requests: {
      verify: async (query) => {
        assert.deepEqual(query, {
          consumer,
          projectKey,
          name,
          version: 1,
          authority: `authority:${consumer}`
        })
        return true
      }
    },
    workspaces: {
      createFolder: async () => ({
        status: 'created',
        workspaceId: 'folder:issue-home',
        hostId: 'local',
        path: join(dir, 'issue-home')
      })
    },
    sessions: {
      launch: async (request) => {
        launches.push(request)
        return {
          status: 'started',
          sessionId: `session-${launches.length}`,
          agent: request.agent,
          model: request.model ?? null,
          surface: 'chat',
          startedAt: new Date().toISOString()
        }
      }
    }
  })

  await t.test(
    'an Issues start uses host invocation authority and creates one workstream and agent',
    async () => {
      const request = {
        operationId: 'issue-start',
        workspace: 'worktree:issue-source',
        brief: 'Copy a week as Markdown',
        tracker: {
          namespace: 'quirky.issues',
          projectKey,
          uid: 'issue-uid',
          id: 'QRK-1',
          revision: 1
        },
        approval: {
          subject: 'owner',
          digest: '1'.repeat(64),
          expiresAt: Date.now() + 60_000
        }
      }
      const caller = providerContext('quirky.issues', 'work.create')
      const started = await invoke('provide.work.create', caller, request)
      assert.equal(started.status, 'committed')
      assert.equal(launches.length, 1)
      assert.equal(launches[0].workspaceId, 'folder:issue-home')
      assert.equal(launches[0].prompt, request.brief)
      assert.deepEqual(await invoke('provide.work.create', caller, request), started)
      assert.equal(launches.length, 1)
      assert.deepEqual(
        await invoke('provide.operations.get', providerContext('quirky.issues', 'operations.get'), {
          operationId: request.operationId
        }),
        started
      )
      const persisted = await invoke('panel.read', ctx, { projectKey, view: 'overview' })
      assert.equal(persisted.active.length, 2)
      assert.ok(persisted.active.some((ws) => `workstream:${ws.id}` === started.reference))
    }
  )

  await t.test(
    'Pipelines can acquire a scope and launch a worker through the same host contract',
    async () => {
      const acquired = await invoke(
        'provide.scope.acquire',
        providerContext('quirky.pipelines', 'scope.acquire'),
        {
          mode: 'restricted-one-off',
          operationId: 'pipeline-start',
          workspaceId: 'worktree:pipeline-source',
          hostId: 'local',
          workspaceLabel: 'Pipeline source',
          goal: 'Search saved formations',
          workerLimit: 1
        }
      )
      assert.equal(acquired.status, 'acquired')
      assert.equal(acquired.snapshot.members[0].workspaceId, 'worktree:pipeline-source')
      const started = await invoke(
        'provide.scope.startWorker',
        providerContext('quirky.pipelines', 'scope.startWorker'),
        {
          operationId: 'pipeline-worker',
          leaseId: acquired.lease.leaseId,
          token: acquired.lease.token,
          scopeId: acquired.snapshot.scopeId,
          expectedEpoch: acquired.snapshot.lifecycleEpoch,
          expectedMembershipRevision: acquired.snapshot.membershipRevision,
          memberKey: acquired.snapshot.members[0].memberKey,
          hostId: 'local',
          role: 'work',
          agent: 'claude',
          prompt: 'Search saved formations',
          interactive: false
        }
      )
      assert.equal(started.status, 'started')
      assert.equal(launches.length, 2)
      assert.equal(launches[1].workspaceId, 'worktree:pipeline-source')
      assert.equal(launches[1].leaseId, acquired.lease.leaseId)
      const released = await invoke(
        'provide.scope.release',
        providerContext('quirky.pipelines', 'scope.release'),
        {
          operationId: 'pipeline-release',
          leaseId: acquired.lease.leaseId,
          token: acquired.lease.token,
          scopeId: acquired.snapshot.scopeId,
          outcome: 'finished'
        }
      )
      assert.equal(released.status, 'released')
      assert.equal(released.workspacePreserved, true)
    }
  )

  await t.test(
    'provider authority cannot be supplied in the body or used after access is revoked',
    async () => {
      const caller = providerContext('quirky.issues', 'operations.get')
      const forgedEnvelope = {
        consumer: 'quirky.issues',
        projectKey,
        authority: 'authority:quirky.issues',
        input: { operationId: 'issue-start' }
      }
      const denied = [
        { invocation: undefined },
        { invocation: ctx.invocation },
        { invocation: { ...caller.invocation, authority: undefined } },
        { invocation: { ...caller.invocation, projectKeys: [] } },
        { invocation: { ...caller.invocation, projectKeys: [projectKey, 'project:other'] } },
        { requests: { verify: async () => false } },
        { projects: { catalog: async () => ({ approved: [] }) } }
      ]
      for (const override of denied) {
        const deniedCaller = {
          ...caller,
          ...override,
          profile: { directory: async () => assert.fail('Denied callers must not open storage') }
        }
        await assert.rejects(
          invoke('provide.operations.get', deniedCaller, forgedEnvelope),
          /scope_denied/
        )
      }
      assert.equal(launches.length, 2)
    }
  )
})
