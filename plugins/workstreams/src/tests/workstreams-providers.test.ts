import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { buildOrchestratorPreamble } from '../domain/workstream-types'
import { WorkstreamsScopeProvider, type ScopeProviderPorts } from '../providers/scope-provider'
import { WorkstreamsWorkStartProvider } from '../providers/work-start-provider'
import { WorkstreamsDb } from '../store/workstreams-db'

describe('Workstreams inter-plugin v1 providers (quirky.pipelines, quirky.issues, and second unrelated consumer)', () => {
  it('serves all 7 scope.* v1 contracts to quirky.pipelines and a second unrelated consumer with lease fencing and restricted one-off scopes', async () => {
    const db = new WorkstreamsDb(':memory:')
    const lifecycle = new WorkstreamLifecycle(db, {})
    const coordination = new WorkstreamCoordination(db, {})
    const decisions = new WorkstreamDecisions(db, {})
    const scope = new WorkstreamsScopeProvider(db, lifecycle, coordination, decisions, {})

    // 1. Restricted one-off scope acquired by quirky.pipelines
    const ro = await scope.acquire('project:p1', 'quirky.pipelines', {
      mode: 'restricted-one-off',
      operationId: 'acq-ro-1',
      workspaceId: 'worktree:wt-oneoff',
      hostId: 'local',
      workspaceLabel: 'One-Off WT',
      goal: 'Fix crash',
      workerLimit: 1
    })
    expect(ro.status).toBe('acquired')
    if (ro.status !== 'acquired') {
      return
    }
    expect(ro.snapshot.restricted).toBe(true)
    expect(ro.snapshot.listedInWorkstreams).toBe(false)

    // worker limit 1: the next stage's agent takes the slot and the earlier one is ended
    const w1 = await scope.startWorker('project:p1', {
      operationId: 'sw-1',
      leaseId: ro.lease.leaseId,
      token: ro.lease.token,
      scopeId: ro.snapshot.scopeId,
      expectedEpoch: ro.snapshot.lifecycleEpoch,
      expectedMembershipRevision: ro.snapshot.membershipRevision,
      memberKey: ro.snapshot.members[0]!.memberKey,
      hostId: 'local',
      role: 'work',
      agent: 'claude',
      prompt: 'Fix the crash',
      interactive: false
    })
    expect(w1.status).toBe('started')
    const w2 = await scope.startWorker('project:p1', {
      operationId: 'sw-2',
      leaseId: ro.lease.leaseId,
      token: ro.lease.token,
      scopeId: ro.snapshot.scopeId,
      expectedEpoch: ro.snapshot.lifecycleEpoch,
      expectedMembershipRevision: ro.snapshot.membershipRevision,
      memberKey: ro.snapshot.members[0]!.memberKey,
      hostId: 'local',
      role: 'check',
      agent: 'claude',
      prompt: 'Second worker',
      interactive: false
    })
    expect(w2.status).toBe('started')
    const workers = db
      .getWorkstream('project:p1', ro.snapshot.scopeId)!
      .sessions.filter((s) => s.role === 'worker')
    expect(workers.filter((s) => !s.stoppedAt).map((s) => s.sessionId)).toEqual([
      w2.status === 'started' ? w2.sessionId : ''
    ])
    expect(workers).toHaveLength(2)

    // Report and decision request + owner settlement appear on scope.changes cursor
    const rep = scope.report('project:p1', {
      operationId: 'rep-1',
      leaseId: ro.lease.leaseId,
      token: ro.lease.token,
      scopeId: ro.snapshot.scopeId,
      expectedEpoch: ro.snapshot.lifecycleEpoch,
      kind: 'stage.done',
      summary: 'Implementation passed unit tests',
      mirrorToLiaison: false
    })
    expect(rep.status).toBe('recorded')

    const dec = await scope.requestDecision('project:p1', {
      operationId: 'req-dec-1',
      leaseId: ro.lease.leaseId,
      token: ro.lease.token,
      scopeId: ro.snapshot.scopeId,
      expectedEpoch: ro.snapshot.lifecycleEpoch,
      correlationId: 'corr-gate-1',
      kind: 'gate-approval',
      floor: 'required-stage',
      title: 'Approve stage?',
      body: 'All tests passed.',
      options: [{ id: 'approve', label: 'Approve' }]
    })
    expect(dec.status).toBe('filed')
    if (dec.status === 'filed') {
      // the card names the workstream, since the source line only names the project
      expect(
        db
          .getWorkstream('project:p1', ro.snapshot.scopeId)
          ?.decisions.find((d) => d.id === dec.decisionId)?.question
      ).toBe('One-Off WT: Approve stage?\n\nAll tests passed.')
      await decisions.settleDecision({
        projectKey: 'project:p1',
        workstreamId: ro.snapshot.scopeId,
        decisionId: dec.decisionId,
        optionId: 'approve',
        actor: 'phone',
        role: 'owner'
      })
    }

    const changes = scope.changes('project:p1', { scopeId: ro.snapshot.scopeId })
    expect(changes.events.some((e) => e.kind === 'scope.decision.settled')).toBe(true)

    // Idempotent release preserves attached workspace
    const rel1 = await scope.release('project:p1', {
      operationId: 'rel-1',
      leaseId: ro.lease.leaseId,
      token: ro.lease.token,
      scopeId: ro.snapshot.scopeId,
      outcome: 'finished'
    })
    expect(rel1).toMatchObject({ status: 'released', workspacePreserved: true })
    const rel2 = await scope.release('project:p1', {
      operationId: 'rel-2',
      leaseId: ro.lease.leaseId,
      token: ro.lease.token,
      scopeId: ro.snapshot.scopeId,
      outcome: 'finished'
    })
    expect(rel2).toMatchObject({ status: 'already_released', workspacePreserved: true })

    // 2. Unrelated second consumer acquires an ordinary workstream scope cleanly
    const normal = await lifecycle.create({
      operationId: 'ws-normal',
      projectKey: 'project:p1',
      name: 'Release Audit'
    })
    expect(normal.status).toBe('created')
    if (normal.status !== 'created') {
      return
    }
    const acq2 = await scope.acquire('project:p1', 'lab.scope-consumer', {
      mode: 'attach',
      operationId: 'acq-second-consumer',
      scopeId: normal.workstream.id,
      expectedEpoch: 1,
      expectedMembershipRevision: 1
    })
    expect(acq2.status).toBe('acquired')
    // Competing consumer cannot double-lease the same scope
    expect(
      await scope.acquire('project:p1', 'quirky.pipelines', {
        mode: 'attach',
        operationId: 'acq-conflict',
        scopeId: normal.workstream.id,
        expectedEpoch: 1,
        expectedMembershipRevision: 1
      })
    ).toMatchObject({ status: 'refused', code: 'already_leased' })
    db.close()
  })

  describe('ending the agents of a released scope', () => {
    async function startAgent(mode: 'one-off' | 'attached') {
      const db = new WorkstreamsDb(':memory:')
      onTestFinished(() => db.close())
      const live = new Set<string>()
      const stop = vi.fn(async ({ sessionId }: { sessionId: string }) => ({
        status: live.delete(sessionId) ? ('stopped' as const) : ('not_found' as const)
      }))
      const launch = async (input: { agent: string }) => {
        live.add('sess-1')
        return {
          status: 'started' as const,
          sessionId: 'sess-1',
          surface: 'chat' as const,
          agent: input.agent,
          model: null,
          startedAt: '2026-12-25T00:00:00.000Z'
        }
      }
      const lifecycle = new WorkstreamLifecycle(db, {})
      const scope = new WorkstreamsScopeProvider(
        db,
        lifecycle,
        new WorkstreamCoordination(db, {}),
        new WorkstreamDecisions(db, {}),
        // SAFETY: starting and releasing a worker only calls sessions.launch and sessions.stop.
        { sessions: { launch, stop } as unknown as NonNullable<ScopeProviderPorts['sessions']> }
      )
      const acquireOneOff = (operationId: string) =>
        scope.acquire('project:p1', 'quirky.pipelines', {
          mode: 'restricted-one-off',
          operationId,
          workspaceId: 'worktree:wt-stop',
          hostId: 'local',
          workspaceLabel: 'Stop WT',
          goal: 'Fix crash',
          workerLimit: 1
        })
      const acquireAttached = async () => {
        const created = await lifecycle.create({
          operationId: 'ws-attached',
          projectKey: 'project:p1',
          name: 'Release Audit'
        })
        if (created.status !== 'created') {
          throw new Error(created.reason)
        }
        const { id, revision } = created.workstream
        const attached = lifecycle.attachMember({
          projectKey: 'project:p1',
          workstreamId: id,
          expectedRevision: revision,
          workspaceId: 'worktree:wt-stop',
          hostId: 'local',
          label: 'Stop WT',
          isFolder: false
        })
        expect(attached).toMatchObject({ ok: true })
        const ws = db.getWorkstream('project:p1', id)!
        return scope.acquire('project:p1', 'quirky.pipelines', {
          mode: 'attach',
          operationId: 'acq-attached',
          scopeId: id,
          expectedEpoch: ws.lifecycleEpoch,
          expectedMembershipRevision: ws.membershipRevision
        })
      }
      const acquired = await (mode === 'one-off' ? acquireOneOff('acq-one-off') : acquireAttached())
      if (acquired.status !== 'acquired') {
        throw new Error(acquired.reason)
      }
      const { lease, snapshot } = acquired
      const authority = { leaseId: lease.leaseId, token: lease.token, scopeId: snapshot.scopeId }
      expect(
        await scope.startWorker('project:p1', {
          ...authority,
          operationId: 'sw-stage',
          expectedEpoch: snapshot.lifecycleEpoch,
          expectedMembershipRevision: snapshot.membershipRevision,
          memberKey: snapshot.members[0]!.memberKey,
          hostId: 'local',
          role: 'work',
          agent: 'claude',
          prompt: 'Fix the crash',
          interactive: false
        })
      ).toMatchObject({ status: 'started', sessionId: 'sess-1' })
      return {
        live,
        stop,
        acquireOneOff,
        worker: () => db.getWorkstream('project:p1', snapshot.scopeId)!.sessions[0],
        release: (outcome: 'stopped' | 'finished' | 'worktree-removed') =>
          scope.release('project:p1', { ...authority, operationId: `rel-${outcome}`, outcome })
      }
    }

    it.each(['stopped', 'worktree-removed'] as const)(
      'stops the working agent of a one-off released as %s',
      async (outcome) => {
        const f = await startAgent('one-off')
        expect(await f.release(outcome)).toMatchObject({ status: 'released' })
        expect(f.live.size).toBe(0)
        expect(f.worker()).toMatchObject({ sessionId: 'sess-1', stoppedAt: expect.any(String) })
      }
    )

    it('keeps the worktree claimed until a failed stop is retried', async () => {
      const f = await startAgent('one-off')
      f.stop.mockRejectedValueOnce(new Error('host offline'))
      expect(await f.release('stopped')).toMatchObject({
        status: 'refused',
        code: 'peer_unreachable'
      })
      expect(f.worker()).toMatchObject({ stoppedAt: null })
      expect(await f.acquireOneOff('acq-too-early')).toMatchObject({ status: 'refused' })

      expect(await f.release('stopped')).toMatchObject({ status: 'released' })
      expect(f.live.size).toBe(0)
      expect(await f.acquireOneOff('acq-next')).toMatchObject({ status: 'acquired' })
    })

    it('stops the pipeline worker on an attached scope when the run stops', async () => {
      const f = await startAgent('attached')
      expect(await f.release('stopped')).toMatchObject({ status: 'released' })
      expect(f.live.size).toBe(0)
      expect(f.worker()).toMatchObject({ sessionId: 'sess-1', stoppedAt: expect.any(String) })
    })

    it.each(['one-off', 'attached'] as const)(
      'keeps the last agent of a finished %s scope',
      async (mode) => {
        const f = await startAgent(mode)
        expect(await f.release('finished')).toMatchObject({ status: 'released' })
        expect([...f.live]).toEqual(['sess-1'])
        expect(f.worker()).toMatchObject({ stoppedAt: null })
      }
    )
  })

  it('keeps no lease when building the acquire reply fails, so the next Run pipeline is not refused', async () => {
    const db = new WorkstreamsDb(':memory:')
    const lifecycle = new WorkstreamLifecycle(db, {})
    const scope = new WorkstreamsScopeProvider(
      db,
      lifecycle,
      new WorkstreamCoordination(db, {}),
      new WorkstreamDecisions(db, {}),
      {}
    )
    const created = await lifecycle.create({
      operationId: 'ws-wrk2-30',
      projectKey: 'project:p1',
      name: 'WRK2-30: "Save this day" button on the day page keeps that day as a text file'
    })
    if (created.status !== 'created') {
      throw new Error(created.reason)
    }
    const attach = (operationId: string) =>
      scope.acquire('project:p1', 'quirky.pipelines', {
        mode: 'attach',
        operationId,
        scopeId: created.workstream.id,
        expectedEpoch: 1,
        expectedMembershipRevision: 1
      })
    // a reply that fails validation must not leave the lease behind.
    vi.spyOn(lifecycle, 'toScopeSnapshot').mockImplementationOnce(() => {
      throw new Error('invalid snapshot')
    })
    await expect(attach('acq-first-press')).rejects.toThrow('invalid snapshot')
    expect(await attach('acq-second-press')).toMatchObject({ status: 'acquired' })
    db.close()
  })

  it('starts a pipeline on WRK2-30 after its coordinator attached worktrees, and hands the request to that coordinator', async () => {
    const db = new WorkstreamsDb(':memory:')
    const send = vi.fn(async (input: { operationId: string; prompt: string }) => ({
      status: 'sent' as const,
      operationId: input.operationId
    }))
    const lifecycle = new WorkstreamLifecycle(db, {})
    const scope = new WorkstreamsScopeProvider(
      db,
      lifecycle,
      new WorkstreamCoordination(db, {}),
      new WorkstreamDecisions(db, {}),
      // SAFETY: the handoff only calls sessions.send.
      { sessions: { send } as unknown as NonNullable<ScopeProviderPorts['sessions']> }
    )
    try {
      const created = await lifecycle.create({
        operationId: 'ws-wrk2-30',
        projectKey: 'project:p1',
        name: 'WRK2-30: "Save this day" button on the day page keeps that day as a text file'
      })
      if (created.status !== 'created') {
        throw new Error(created.reason)
      }
      const wsId = created.workstream.id
      const live = db.getWorkstream('project:p1', wsId)!
      const liveRevision = live.revision
      live.orchestratorSessionId = 'wsess_wrk2coord01'
      live.revision += 1
      db.updateWorkstreamCas(live, liveRevision)
      // the coordinator attaches worktrees by their full workspace ids, as WRK2-30's did.
      for (const branch of [
        'wrk2-30-save-this-day-as-a-text-file-service',
        'wrk2-30-save-this-day-as-a-text-file-ui'
      ]) {
        const current = db.getWorkstream('project:p1', wsId)!
        const attached = lifecycle.attachMember({
          projectKey: 'project:p1',
          workstreamId: wsId,
          expectedRevision: current.revision,
          workspaceId: `64f3ca8d-2b1e-4c55-9a0f-7d3e1b6c9a21::/Users/owner/quirky/workspaces/workday-digest-service/${branch}`,
          hostId: 'local',
          label: branch,
          isFolder: false
        })
        expect(attached).toMatchObject({ ok: true })
      }
      const fetched = scope.get('project:p1', { scopeId: wsId })
      if (!fetched.found) {
        throw new Error(fetched.reason)
      }
      expect(fetched.snapshot.members.map((m) => m.memberKey)).toContain(
        'attached:1:64f3ca8d-2b1e-4c55-9a0f-7d3e1b6c9a21::/Users/owner/quirky/workspaces/workday-digest-service/wrk2-30-save-this-day-as-a-text-file-ui'
      )
      expect(scope.changes('project:p1', { scopeId: wsId }).events).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: 'scope.member.changed' })])
      )
      const acquired = await scope.acquire('project:p1', 'quirky.pipelines', {
        mode: 'attach',
        operationId: 'acq-wrk2-30',
        scopeId: wsId,
        expectedEpoch: fetched.snapshot.lifecycleEpoch,
        expectedMembershipRevision: fetched.snapshot.membershipRevision
      })
      if (acquired.status !== 'acquired') {
        throw new Error(acquired.reason)
      }
      expect(
        scope.report('project:p1', {
          operationId: 'rep-applied',
          leaseId: acquired.lease.leaseId,
          token: acquired.lease.token,
          scopeId: wsId,
          expectedEpoch: acquired.snapshot.lifecycleEpoch,
          kind: 'pipeline-applied',
          summary:
            'Applied pipeline Feature. The owner wants: Save this day as a text file from the day page',
          subject: 'discovery',
          mirrorToLiaison: true,
          payload: {
            runId: 'prun_wrk2_30',
            pipelineName: 'Feature',
            firstStage: 'Discovery',
            request: 'Save this day as a text file from the day page'
          }
        })
      ).toMatchObject({ status: 'recorded' })
      await scope.deliverPipelineHandoffs('project:p1')
      await scope.deliverPipelineHandoffs('project:p1')
      expect(send).toHaveBeenCalledTimes(1)
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          projectKey: 'project:p1',
          sessionId: 'wsess_wrk2coord01',
          prompt: expect.stringContaining(
            'The owner wants: Save this day as a text file from the day page'
          )
        })
      )
      const prompt = send.mock.calls[0]![0].prompt
      expect(prompt).toContain('Pipeline "Feature" was applied')
      expect(prompt).toContain('Run: prun_wrk2_30')
      expect(prompt).toContain('First stage: Discovery')

      // a dead coordinator refuses the second handoff; the restarted agent must still get it.
      send.mockRejectedValueOnce(new Error('session_not_found'))
      expect(
        scope.report('project:p1', {
          operationId: 'rep-applied-again',
          leaseId: acquired.lease.leaseId,
          token: acquired.lease.token,
          scopeId: wsId,
          expectedEpoch: acquired.snapshot.lifecycleEpoch,
          kind: 'pipeline-applied',
          summary: 'Applied pipeline Feature. The owner wants: Also keep the day as a PDF',
          subject: 'discovery',
          mirrorToLiaison: true,
          payload: { runId: 'prun_wrk2_30', request: 'Also keep the day as a PDF' }
        })
      ).toMatchObject({ status: 'recorded' })
      await scope.deliverPipelineHandoffs('project:p1')
      expect(send).toHaveBeenCalledTimes(2)
      const restarted = db.getWorkstream('project:p1', wsId)!
      const restartedRevision = restarted.revision
      restarted.orchestratorSessionId = 'wsess_wrk2coord02'
      restarted.revision += 1
      db.updateWorkstreamCas(restarted, restartedRevision)
      await scope.deliverPipelineHandoffs('project:p1')
      await scope.deliverPipelineHandoffs('project:p1')
      expect(send).toHaveBeenCalledTimes(3)
      expect(send.mock.calls[2]![0]).toMatchObject({
        sessionId: 'wsess_wrk2coord02',
        prompt: expect.stringContaining('The owner wants: Also keep the day as a PDF')
      })
    } finally {
      db.close()
    }
  })

  it('keeps a complete v2 issue prompt as the coordinator goal without weakening v1', async () => {
    const db = new WorkstreamsDb(':memory:')
    try {
      const lifecycle = new WorkstreamLifecycle(db, {})
      const work = new WorkstreamsWorkStartProvider(
        db,
        lifecycle,
        new WorkstreamCoordination(db, {})
      )
      const stop = 'If I already have this, stop.'
      const prompt = `${'x'.repeat(32_768 - stop.length)}${stop}`
      const request = {
        operationId: 'full-issue-start',
        workspace: 'folder:layouts',
        brief: 'Share layouts',
        prompt,
        tracker: {
          namespace: 'quirky.issues',
          projectKey: 'folder:layouts',
          uid: 'issue-1',
          id: 'LAY-1',
          revision: 1
        }
      }
      await expect(work.workCreate('folder:layouts', request)).rejects.toThrow()
      expect(db.listWorkstreams('folder:layouts')).toHaveLength(0)
      const created = await work.workCreate('folder:layouts', request, 2)
      expect(created.status).toBe('committed')
      expect(db.listWorkstreams('folder:layouts')).toMatchObject([
        { name: 'LAY-1: Share layouts', goal: prompt, tracker: request.tracker }
      ])
      expect(await work.workCreate('folder:layouts', request, 2)).toEqual(created)
      const records = db.listWorkstreams('folder:layouts')
      expect(records).toHaveLength(1)
      expect(records[0].members).toEqual([])
      expect(buildOrchestratorPreamble(records[0]).length).toBeLessThanOrEqual(65_536)
      await expect(
        work.workCreate(
          'folder:layouts',
          {
            ...request,
            operationId: 'too-long',
            prompt: `${prompt}x`
          },
          2
        )
      ).rejects.toThrow()
      expect(db.listWorkstreams('folder:layouts')).toHaveLength(1)
      expect(work.operationsGet('folder:layouts', { operationId: request.operationId })).toEqual(
        created
      )
    } finally {
      db.close()
    }
  })

  it.each(['folder:layouts', 'worktree:repo::/layouts'])(
    'starts two issues in %s without claiming their shared workspace',
    async (workspace) => {
      const db = new WorkstreamsDb(':memory:')
      const projectKey = workspace.startsWith('folder:') ? workspace : 'project:repo:repo'
      try {
        const work = new WorkstreamsWorkStartProvider(
          db,
          new WorkstreamLifecycle(db, {}),
          new WorkstreamCoordination(db, {})
        )
        for (const id of ['LAY-1', 'LAY-2']) {
          const request = {
            operationId: `start-${id}`,
            workspace,
            brief: `Fix ${id}`,
            prompt: `Work on ${id}. If I already have this, stop.\n\nWorkspace: ${workspace}`,
            tracker: { namespace: 'quirky.issues', projectKey, uid: id, id, revision: 1 }
          }
          const outcome = await work.workCreate(projectKey, request, 2)
          expect(outcome.status).toBe('committed')
          expect(await work.workCreate(projectKey, request, 2)).toEqual(outcome)
          expect(work.operationsGet(projectKey, { operationId: request.operationId })).toEqual(
            outcome
          )
          const record = db.listWorkstreams(projectKey).find((ws) => ws.tracker?.id === id)
          expect(record).toMatchObject({ status: 'active', goal: request.prompt, members: [] })
        }
        expect(db.listWorkstreams(projectKey)).toHaveLength(2)
        expect(db.findWorkspaceHolder(workspace.replace(/^(worktree|folder):/, ''))).toBeNull()
      } finally {
        db.close()
      }
    }
  )

  it('serves all 7 work.*/workflows.* v1 contracts to quirky.issues with idempotency and feed_workstream todos', async () => {
    const db = new WorkstreamsDb(':memory:')
    const lifecycle = new WorkstreamLifecycle(db, {})
    const coordination = new WorkstreamCoordination(db, {})
    const work = new WorkstreamsWorkStartProvider(db, lifecycle, coordination)

    const tracker = {
      namespace: 'quirky.issues',
      projectKey: 'project:p1',
      uid: 'uid-1',
      id: 'QRK-42',
      revision: 1
    }

    // work.create + idempotent retry + operations.get
    const created = await work.workCreate('project:p1', {
      operationId: 'issue-start-42',
      workspace: 'worktree:wt-1',
      brief: 'Fix login redirect loop',
      tracker
    })
    expect(created.status).toBe('committed')
    const retry = await work.workCreate('project:p1', {
      operationId: 'issue-start-42',
      workspace: 'worktree:wt-1',
      brief: 'Fix login redirect loop',
      tracker
    })
    expect(retry).toEqual(created)
    expect(work.operationsGet('project:p1', { operationId: 'issue-start-42' })).toEqual(created)
    expect(work.operationsGet('project:p1', { operationId: 'unknown-op' })).toEqual({
      status: 'missing',
      operationId: 'unknown-op'
    })

    // workflows.launch (new_workstream) + workflows.find + workflows.status
    const launched = await work.workflowsLaunch('project:p1', {
      operationId: 'wf-launch-1',
      origin: {
        stepKey: 'run1/step1',
        attempt: 1,
        lineage: { runId: 'run1', stepId: 'step1', depth: 0 }
      },
      plan: { action: 'new_workstream', orchestratorAgent: 'claude' },
      intent: { title: 'Investigate QRK-42' },
      brief: 'Investigate login redirect loop',
      tracker
    })
    expect(launched.status).toBe('started')
    if (launched.status !== 'started') {
      return
    }
    expect(launched.resource.kind).toBe('workstream')
    expect(work.workflowsFind('project:p1', { stepKey: 'run1/step1' })).toMatchObject({
      state: 'live',
      attempt: 1,
      resource: launched.resource
    })
    expect(work.workflowsStatus('project:p1', { resource: launched.resource })).toEqual({
      state: 'running',
      attention: null
    })

    // workflows.launch (feed_workstream -> todo) + completion reflected in workflows.status
    const fed = await work.workflowsLaunch('project:p1', {
      operationId: 'wf-launch-2',
      origin: {
        stepKey: 'run1/step2',
        attempt: 1,
        lineage: { runId: 'run1', stepId: 'step2', depth: 0 }
      },
      plan: { action: 'feed_workstream', workstreamId: launched.resource.workstreamId },
      intent: { title: 'Add regression test' },
      brief: 'Add regression test for QRK-42',
      tracker
    })
    expect(fed.status).toBe('started')
    if (fed.status === 'started' && fed.resource.kind === 'todo') {
      coordination.updateTodo({
        projectKey: 'project:p1',
        workstreamId: fed.resource.workstreamId,
        todoId: fed.resource.todoId,
        state: 'done'
      })
      expect(work.workflowsStatus('project:p1', { resource: fed.resource })).toEqual({
        state: 'done',
        prUrl: null
      })
    }

    const catalog = await work.workflowsCatalog('project:p1', {})
    expect(catalog.workstreams.length).toBeGreaterThanOrEqual(2)
    db.close()
  })

  it('accepts a workflow launch as earlier Issues releases send it, but not with a pipeline', async () => {
    const db = new WorkstreamsDb(':memory:')
    const lifecycle = new WorkstreamLifecycle(db, {})
    const work = new WorkstreamsWorkStartProvider(db, lifecycle, new WorkstreamCoordination(db, {}))
    const target = await lifecycle.create({
      operationId: 'create-1',
      projectKey: 'project:p1',
      name: 'Test gaps'
    })
    if (target.status !== 'created') {
      throw new Error('expected a workstream')
    }
    const request = (stepId: string, plan: Record<string, unknown>) => ({
      operationId: `launch-${stepId}`,
      origin: {
        stepKey: `run1/${stepId}`,
        attempt: 1,
        lineage: { runId: 'run1', stepId, depth: 1 }
      },
      plan: {
        workstreamId: null,
        orchestratorAgent: null,
        orchestratorModel: null,
        repoId: null,
        baseRef: null,
        ...plan
      },
      intent: { worktreeName: null, branchName: null, title: `QRK-42 ${'x'.repeat(300)}` },
      brief: 'x'.repeat(300),
      tracker: {
        namespace: 'quirky.issues',
        projectKey: 'project:p1',
        uid: 'uid-42',
        id: 'QRK-42',
        revision: 1
      }
    })

    const fed = await work.workflowsLaunch(
      'project:p1',
      request('feed', { action: 'feed_workstream', workstreamId: target.workstream.id })
    )
    expect(fed).toMatchObject({
      status: 'started',
      resource: { kind: 'todo', workstreamId: target.workstream.id }
    })
    // Earlier releases also reject a status on work that has not ended.
    expect(work.workflowsFind('project:p1', { stepKey: 'run1/feed' })).toEqual({
      state: 'live',
      attempt: 1,
      resource: fed.status === 'started' ? fed.resource : null
    })

    const created = { action: 'new_workstream', orchestratorAgent: 'claude' }
    expect(await work.workflowsLaunch('project:p1', request('new', created))).toMatchObject({
      status: 'started',
      resource: { kind: 'workstream' }
    })
    expect(
      await work.workflowsLaunch('project:p1', {
        ...request('piped', created),
        definition: { id: 'bug-fix', stages: [] }
      })
    ).toMatchObject({ status: 'refused', code: 'pipeline_unsupported' })
    expect(db.listWorkstreams('project:p1')).toHaveLength(2)
    db.close()
  })
})
