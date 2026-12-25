import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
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
  t.after(() => mod.default.dispose())
  let invoke = await preparePlugin(mod.default, commands)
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

  for (const command of ['slot.open', 'slot.workspace']) {
    await t.test(`${command} opens the Workstreams dashboard`, async () => {
      assert.deepEqual(await invoke(command, ctx, {}), { panelId: 'workstreams' })
    })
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

  await t.test(
    'the background job delivers reported results once without a dashboard refresh',
    async () => {
      const updates = []
      const withdrawn = []
      const checkpoints = []
      const jobContext = {
        ...ctx,
        contracts: { 'ownerApprovals.updates': 1 },
        ownerApprovals: {
          submit: async (input) => {
            updates.push(input)
            return {
              status: 'pending',
              approvalId: 'summary-approval',
              correlationId: input.correlationId
            }
          },
          changes: async () => ({ items: [], cursor: null }),
          withdraw: async (input) => {
            withdrawn.push(input)
            return { withdrawn: true }
          }
        },
        jobs: { checkpoint: async (input) => checkpoints.push(input) }
      }
      const summary = {
        id: created.workstream.id,
        stand: 'Service PR #16 and web PR #15 merged after review.',
        next: 'Open the digest to see how many days each pull request has been waiting.',
        risks: 'Restart the digest before trying it.',
        reason: 'Both repositories finished'
      }
      const saved = await invoke('tools.dispatch', ctx, {
        method: 'call',
        projectKey,
        name: 'workstreams_summary_set',
        input: summary
      })
      assert.equal(saved.ok, true)
      const claim = { lease: { jobId: 'workstreams-approval-sync', token: 'test-lease' } }
      await invoke('job.tick', jobContext, claim)
      assert.equal(updates.length, 1)
      assert.equal(updates[0].projectKey, projectKey)
      assert.equal(updates[0].informational, true)
      assert.equal(updates[0].options, undefined)
      assert.ok(updates[0].question.includes(summary.stand))
      assert.ok(updates[0].question.includes(summary.next))
      assert.ok(updates[0].question.includes(summary.risks))
      assert.equal(checkpoints[0].status, 'queued')

      mod.default.dispose()
      invoke = await preparePlugin(mod.default, commands)
      await invoke('job.tick', jobContext, claim)
      assert.equal(updates.length, 1)
      assert.equal(checkpoints.length, 2)
      const latest = { ...summary, stand: 'Both changes are ready to try in the running digest.' }
      assert.equal(
        (
          await invoke('tools.dispatch', ctx, {
            method: 'call',
            projectKey,
            name: 'workstreams_summary_set',
            input: latest
          })
        ).ok,
        true
      )
      await invoke('job.tick', jobContext, claim)
      assert.deepEqual(withdrawn, [{ projectKey, correlationId: updates[0].correlationId }])
      assert.equal(updates.length, 2)
      assert.ok(updates[1].question.includes(latest.stand))
      assert.ok(!updates[1].question.includes(created.workstream.id))
      assert.ok(!updates[1].question.includes('Reported at'))
      assert.equal(checkpoints.length, 3)
    }
  )

  await t.test(
    'names its open workstreams for Project Resources and works without it',
    async () => {
      const id = created.workstream.id
      const caller = (name) => ({
        ...ctx,
        invocation: {
          kind: 'plugin',
          subject: 'quirky.project-resources',
          authority: 'authority:resources',
          projectKeys: [projectKey]
        },
        requests: { verify: async (query) => query.name === name }
      })
      const { items } = await invoke('provide.workstreams.list', caller('workstreams.list'), {})
      assert.deepEqual(
        items.map((item) => [item.id, item.name]),
        [[id, 'Release Smoke']]
      )
      const record = { type: 'workstream', id }
      const resolved = await invoke('provide.captures.resolve', caller('captures.resolve'), record)
      assert.deepEqual([resolved.state, resolved.title], ['found', 'Release Smoke'])
      const standalone = {
        ...ctx,
        requests: { send: async () => ({ available: false, reason: 'not_enabled' }) }
      }
      assert.deepEqual(
        await invoke('panel.read', standalone, { projectKey, view: 'resources', workstreamId: id }),
        { ok: false, code: 'unavailable' }
      )
    }
  )

  // Unapproved project must be denied.
  await assert.rejects(
    invoke('panel.read', ctx, { projectKey: 'project:denied', view: 'overview' }),
    /scope_denied/
  )

  const launches = []
  const providerContext = (consumer, name, version = 1) => ({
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
          version,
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

  await t.test(
    'Project Resources starts one Workstream without a tracker and reads its launch back',
    async () => {
      const digest = '3'.repeat(64)
      const operationId = `start:${digest}`
      const coordinators = []
      const caller = {
        ...providerContext('quirky.project-resources', 'work.createFromResources'),
        workspaces: {
          createFolder: async () => ({
            status: 'created',
            workspaceId: 'folder:resources-home',
            hostId: 'local',
            path: join(dir, 'resources-home'),
            createdFiles: []
          })
        },
        sessions: {
          launch: async (request) => {
            coordinators.push(request)
            return {
              status: 'started',
              sessionId: 'resources-coordinator',
              agent: request.agent,
              model: null,
              surface: 'terminal',
              startedAt: new Date().toISOString()
            }
          }
        }
      }
      const request = {
        operationId,
        title: 'Compare exports',
        prompt: 'Compare the two exports',
        coordinator: { agent: 'claude', permissionMode: 'ask' },
        source: {
          namespace: 'quirky.project-resources',
          startId: 'start-1',
          digest,
          resources: ['res-1']
        },
        approval: { subject: 'owner', digest, expiresAt: Date.now() + 60_000 }
      }
      const created = await invoke('provide.work.createFromResources', caller, request)
      assert.equal(created.state, 'committed')
      await setImmediate()
      const settled = {
        ...created,
        launch: { state: 'confirmed', sessionId: 'resources-coordinator', promptDelivered: true }
      }
      assert.deepEqual(await invoke('provide.work.createFromResources', caller, request), settled)
      assert.equal(coordinators.length, 1)
      assert.equal(coordinators[0].prompt, request.prompt)
      assert.deepEqual(coordinators[0].reviewed, { surface: 'terminal', permissionMode: 'ask' })
      assert.deepEqual(
        await invoke(
          'provide.operations.get.v2',
          providerContext('quirky.project-resources', 'operations.get', 2),
          { operationId }
        ),
        settled
      )
      const detail = await invoke('panel.read', ctx, {
        projectKey,
        view: 'detail',
        workstreamId: created.workstreamId
      })
      assert.equal(detail.workstream.tracker, null)
      assert.equal(detail.workstream.workerCap, 4)
    }
  )

  await t.test(
    'creation returns while startup is pending and its database stays open for completion',
    async () => {
      let pending = Promise.withResolvers()
      let launches = 0
      const launchingContext = {
        ...ctx,
        workspaces: {
          createFolder: async ({ name }) => ({
            status: 'created',
            workspaceId: `quirky.workstreams:folder:${name}`,
            hostId: 'local',
            path: join(dir, name),
            createdFiles: []
          })
        },
        sessions: {
          launch: () => {
            launches += 1
            return pending.promise
          }
        }
      }
      const request = {
        projectKey,
        action: 'workstream.create',
        payload: { operationId: 'release-slow-launch', name: 'Slow launch', goal: 'Keep working' }
      }
      const created = await invoke('panel.action', launchingContext, request)
      assert.equal(created.status, 'created')
      assert.equal(created.workstream.orchestratorSessionId, null)
      assert.deepEqual(await invoke('panel.action', launchingContext, request), created)
      assert.equal(launches, 1)
      await invoke('panel.action', launchingContext, {
        projectKey,
        action: 'todo.add',
        payload: { workstreamId: created.workstream.id, text: 'Edit during startup' }
      })
      pending.resolve({
        status: 'started',
        sessionId: 'release-orchestrator',
        surface: 'chat',
        agent: 'claude',
        model: null,
        startedAt: '2026-12-22T00:00:00.000Z'
      })
      await setImmediate()
      const detail = await invoke('panel.read', ctx, {
        projectKey,
        view: 'detail',
        workstreamId: created.workstream.id
      })
      assert.equal(detail.workstream.orchestratorSessionId, 'release-orchestrator')
      assert.equal(detail.workstream.todos[0].text, 'Edit during startup')

      pending = Promise.withResolvers()
      const interrupted = await invoke('panel.action', launchingContext, {
        projectKey,
        action: 'workstream.create',
        payload: { operationId: 'release-interrupted-launch', name: 'Interrupted launch' }
      })
      mod.default.dispose()
      const reloaded = await preparePlugin(mod.default, commands)
      const readInterrupted = () =>
        reloaded('panel.read', ctx, {
          projectKey,
          view: 'detail',
          workstreamId: interrupted.workstream.id
        })
      const stopped = await readInterrupted()
      assert.equal(stopped.workstream.status, 'stopped')
      assert.match(stopped.workstream.stopReason, /startup was interrupted/)
      pending.resolve({
        status: 'started',
        sessionId: 'late-orchestrator',
        surface: 'chat',
        agent: 'claude',
        model: null,
        startedAt: '2026-12-22T00:00:00.000Z'
      })
      await setImmediate()
      const afterLateLaunch = await readInterrupted()
      assert.deepEqual(afterLateLaunch, {
        ...stopped,
        progress: { ...stopped.progress, checkedAt: afterLateLaunch.progress.checkedAt }
      })
    }
  )

  await t.test(
    'an expired Issues replay stays pending across reload until creation finishes',
    async () => {
      const current = await preparePlugin(mod.default, commands)
      const entered = Promise.withResolvers()
      const home = Promise.withResolvers()
      let folderCalls = 0
      let launches = 0
      const clock = Date.now
      const request = {
        operationId: 'issue-start-during-reload',
        workspace: 'worktree:issue-source',
        brief: 'Recover a start during reload',
        tracker: {
          namespace: 'quirky.issues',
          projectKey,
          uid: 'reload-issue',
          id: 'QRK-2',
          revision: 1
        },
        approval: { subject: 'owner', digest: '2'.repeat(64), expiresAt: clock() + 60_000 }
      }
      const caller = {
        ...providerContext('quirky.issues', 'work.create'),
        workspaces: {
          createFolder: () => {
            folderCalls += 1
            entered.resolve()
            return home.promise
          }
        },
        sessions: {
          launch: () => {
            launches += 1
            throw new Error('No launch is authorized after disposal')
          }
        }
      }
      const original = current('provide.work.create', caller, request)
      let replay
      try {
        await entered.promise
        mod.default.dispose()
        const reloaded = await preparePlugin(mod.default, commands)
        Date.now = () => request.approval.expiresAt
        const lookup = () =>
          reloaded('provide.operations.get', providerContext('quirky.issues', 'operations.get'), {
            operationId: request.operationId
          })
        assert.deepEqual(await lookup(), { status: 'pending', operationId: request.operationId })
        replay = reloaded('provide.work.create', caller, request)
        home.resolve({
          status: 'created',
          workspaceId: 'quirky.workstreams:folder:reload-issue-home',
          hostId: 'local',
          path: join(dir, 'reload-issue-home'),
          createdFiles: []
        })
        const committed = await original
        assert.equal(committed.status, 'committed')
        assert.deepEqual(await replay, committed)
        assert.deepEqual(await lookup(), committed)
        assert.deepEqual(await reloaded('provide.work.create', caller, request), committed)
        assert.equal(folderCalls, 1)
        assert.equal(launches, 0)
        const detail = await reloaded('panel.read', ctx, {
          projectKey,
          view: 'detail',
          workstreamId: committed.reference.slice('workstream:'.length)
        })
        assert.equal(detail.workstream.status, 'stopped')
        assert.match(detail.workstream.stopReason, /startup was interrupted/)
      } finally {
        Date.now = clock
        home.resolve({ status: 'refused', code: 'test_cleanup', reason: 'Test ended' })
        await Promise.allSettled([original, replay])
      }
    }
  )

  await t.test(
    'disposal during home creation lets the foreground command save its result without launching',
    async () => {
      const current = await preparePlugin(mod.default, commands)
      const entered = Promise.withResolvers()
      const home = Promise.withResolvers()
      let launches = 0
      const request = current(
        'panel.action',
        {
          ...ctx,
          workspaces: {
            createFolder: () => {
              entered.resolve()
              return home.promise
            }
          },
          sessions: {
            launch: () => {
              launches += 1
              throw new Error('No launch is authorized after disposal')
            }
          }
        },
        {
          projectKey,
          action: 'workstream.create',
          payload: { operationId: 'release-disposed-home', name: 'Home created during reload' }
        }
      )
      await entered.promise
      mod.default.dispose()
      home.resolve({
        status: 'created',
        workspaceId: 'quirky.workstreams:folder:disposed-home',
        hostId: 'local',
        path: join(dir, 'disposed-home'),
        createdFiles: []
      })
      const created = await request
      assert.equal(created.status, 'created')
      assert.equal(launches, 0)
      const reloaded = await preparePlugin(mod.default, commands)
      const detail = await reloaded('panel.read', ctx, {
        projectKey,
        view: 'detail',
        workstreamId: created.workstream.id
      })
      assert.equal(detail.workstream.status, 'stopped')
      assert.match(detail.workstream.stopReason, /startup was interrupted/)
    }
  )
})
