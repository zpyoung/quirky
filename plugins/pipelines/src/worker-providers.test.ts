import type { Command, Context } from '@quirky/plugin-sdk'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { FakeWorkstreamsProvider } from './contracts/fake-workstreams-provider'
import { PipelineRunStore } from './engine/run-store'
import { DefinitionLibrary } from './library/definition-library'
import { PipelinesDb } from './store/pipelines-db'
import { buildRuntimeCoordinators, registerProviderCommands } from './worker-providers'

const projectKey = 'project:p1'

function setup(projects?: Context['projects']) {
  const db = new PipelinesDb(':memory:', { inMemory: true })
  const close = db.close.bind(db)
  vi.spyOn(db, 'close').mockImplementation(() => {})
  const runs = new PipelineRunStore(db)
  const library = new DefinitionLibrary(db, { persistFiles: false })
  const ws = new FakeWorkstreamsProvider()
  const send = vi.fn<Context['requests']['send']>(async ({ name, input }) => ({
    available: true,
    result: z.record(z.string(), z.unknown()).parse(ws.handle(projectKey, name, input))
  }))
  const readState = vi.fn<Context['executionSnapshots']['readState']>(async () => ({
    state: 'git',
    headOid: 'b'.repeat(40),
    dirty: false,
    dirtyPaths: [],
    activeSessions: 0,
    branch: 'fix/start'
  }))
  const supplied: Pick<Context, 'invocation' | 'requests' | 'executionSnapshots'> & {
    projects?: Context['projects']
  } = {
    invocation: { kind: 'plugin', subject: 'quirky.issues', projectKeys: [projectKey] },
    requests: { send, verify: async () => true },
    executionSnapshots: { readState, run: vi.fn<Context['executionSnapshots']['run']>() },
    ...(projects ? { projects } : {})
  }
  // SAFETY: these handlers only use the typed capabilities supplied by this fixture.
  const context = supplied as Context
  const commands = new Map<string, Command>()
  const openContextDb = vi.fn(async () => ({
    db,
    runs,
    library,
    history: runs.history,
    approved: new Set([projectKey])
  }))
  registerProviderCommands(
    {
      command: (name, command) => {
        commands.set(name, command)
      },
      on() {},
      workflow() {}
    },
    {
      openContextDb,
      requireProject: (approved, key) => {
        if (!approved.has(key)) {
          throw new Error('scope_denied')
        }
        return key
      },
      syncProjectUsage: async () => {},
      resumedAt: () => null
    }
  )
  const invoke = (name: string, input: unknown) => {
    const command = commands.get(`provide.${name}`)
    if (!command) {
      throw new Error(`Unknown command: ${name}`)
    }
    return command(context, input)
  }
  const input = {
    operationId: 'op-start',
    workspace: 'worktree:t1',
    brief: 'Fix search',
    tracker: { namespace: 'quirky.issues', id: 'QRK-1' },
    approval: { subject: 'owner', digest: 'a'.repeat(64), expiresAt: Date.now() + 600_000 }
  }
  return { db, close, runs, ws, send, readState, context, openContextDb, invoke, input }
}

describe('pipeline workstream project boundary', () => {
  it('starts one interactive session, rejects stale controls and switches only after validating the target', async () => {
    const { close, ws, context, send, invoke, runs } = setup()
    const scopeId = 'ws-interactive'
    ws.seedScope({
      projectKey,
      scopeId,
      members: [
        {
          memberKey: 'home',
          workspaceId: 'folder:home',
          hostId: 'local',
          repoId: null,
          label: 'Home',
          kind: 'folder',
          ownership: 'home',
          remote: false
        }
      ]
    })
    context.invocation = {
      kind: 'plugin',
      subject: 'quirky.workstreams',
      projectKeys: [projectKey],
      authority: 'verified'
    }
    const control = (action: string, operationId: string, payload: object) =>
      invoke('workstream.control', { scopeId, action, operationId, ...payload })
    try {
      const first = { pipelineId: 'feature' }
      expect(await control('apply', 'launch', first)).toEqual({ ok: true })
      expect(await control('apply', 'launch', first)).toEqual({ ok: true })
      const run = runs.getActiveRunByScope(projectKey, scopeId)!
      expect(run.stages.discovery?.sessions).toHaveLength(1)
      expect(send.mock.calls.filter(([call]) => call.name === 'scope.startWorker')).toHaveLength(1)
      const detail = await invoke('workstream.detail', { scopeId })
      expect(detail).toMatchObject({ run: { runId: run.runId, currentStageId: 'discovery' } })
      expect(JSON.stringify(detail)).not.toContain(run.lease!.token)
      const seen = { runId: run.runId, expectedRevision: run.revision }
      await expect(
        control('switch', 'invalid', { ...seen, pipelineId: 'bug-fix', startStageId: 'gone' })
      ).rejects.toThrow('unknown_start_stage')
      expect(runs.getActiveRunByScope(projectKey, scopeId)?.runId).toBe(run.runId)
      await control('switch', 'switch', { ...seen, pipelineId: 'bug-fix', startStageId: 'review' })
      const next = runs.getActiveRunByScope(projectKey, scopeId)!
      expect(next.currentStageId).toBe('review')
      await expect(control('stop', 'stop', seen)).rejects.toThrow('stale_run_revision')
      expect(runs.getActiveRunByScope(projectKey, scopeId)?.runId).toBe(next.runId)
    } finally {
      close()
    }
  })

  it.each([
    { legacy: false, secondProjectGranted: true, scopeReads: false },
    { legacy: true, secondProjectGranted: true, scopeReads: false },
    { legacy: false, secondProjectGranted: false, scopeReads: false },
    { legacy: false, secondProjectGranted: false, scopeReads: true },
    { legacy: false, secondProjectGranted: true, scopeReads: true }
  ])(
    'explains an unreadable member, releases the scope, and retries after removing it (legacy: $legacy, granted: $secondProjectGranted)',
    async ({ legacy, secondProjectGranted, scopeReads }) => {
      const { close, ws, runs, readState, context, openContextDb, send } = setup({
        catalog: async () => ({
          approved: [projectKey, 'folder:home', ...(secondProjectGranted ? ['project:p2'] : [])],
          detached: [],
          projects: [
            { id: 'p1', displayName: 'Service', sourceRepoIds: ['r1'] },
            ...(secondProjectGranted
              ? [{ id: 'p2', displayName: 'Web', sourceRepoIds: ['r2'] }]
              : [])
          ],
          repos: [
            { id: 'r1', projectGroupId: null },
            ...(secondProjectGranted ? [{ id: 'r2', projectGroupId: null }] : [])
          ],
          folders: [{ id: 'home', name: 'Workstream home', projectGroupId: null }],
          groups: [],
          worktrees: [
            { id: 't1', repoId: 'r1', projectId: legacy ? null : 'p1' },
            ...(secondProjectGranted
              ? [{ id: 't2', repoId: 'r2', projectId: legacy ? null : 'p2' }]
              : [])
          ]
        })
      })
      if (scopeReads) {
        context.executionSnapshots.supportsScopeReads = true
        if (!secondProjectGranted) {
          context.executionSnapshots.supportsScopeExecution = true
        }
      }
      ws.seedScope({
        projectKey,
        scopeId: 'ws-two-projects',
        members: [
          {
            memberKey: 'home',
            workspaceId: 'folder:home',
            hostId: 'local',
            repoId: null,
            label: 'Home',
            kind: 'folder',
            ownership: 'home',
            remote: false
          },
          {
            memberKey: 'service',
            workspaceId: 'worktree:t1',
            hostId: 'local',
            repoId: 'r1',
            label: 'Service',
            kind: 'git',
            ownership: 'owned',
            remote: false
          },
          {
            memberKey: 'web',
            workspaceId: 'worktree:t2',
            hostId: 'local',
            repoId: 'r2',
            label: 'Web',
            kind: 'git',
            ownership: 'owned',
            remote: false
          }
        ]
      })
      const input = { scopeId: 'ws-two-projects', pipelineId: 'feature', operationId: 'op-attach' }
      try {
        const opened = await openContextDb()
        for (let attempt = 0; attempt < 2; attempt++) {
          const { engine } = buildRuntimeCoordinators(context, opened)
          await expect(engine.apply(projectKey, input)).rejects.toThrow(
            secondProjectGranted
              ? 'A pipeline cannot span two projects yet. Start one run per project with "Run pipeline…" on a new workspace in each project.'
              : 'This workstream has a workspace Pipelines can\'t read: "Web". It is probably in another project. Start one run per project with "Run pipeline…" on a new workspace in each project.'
          )
          expect(runs.getAppliedRun(projectKey, input.operationId)).toBeNull()
          expect(runs.getActiveRunByScope(projectKey, input.scopeId)).toBeNull()
        }
        expect(readState).not.toHaveBeenCalled()
        expect(send.mock.calls.some(([call]) => call.name === 'scope.release')).toBe(true)
        ws.removeMember(input.scopeId, 'web')
        const { engine, scope } = buildRuntimeCoordinators(context, opened)
        const run = await engine.apply(projectKey, input)
        expect(run.status).toBe('running')
        expect(run.stages.discovery?.startingCommitByMember).toEqual({ service: 'b'.repeat(40) })
        expect(readState).toHaveBeenCalledExactlyOnceWith({
          projectKey,
          workspaceId: 'worktree:t1',
          hostId: 'local',
          ...(scopeReads
            ? {
                scope: {
                  runId: run.runId,
                  scopeId: run.scopeId,
                  leaseId: run.lease!.leaseId,
                  token: run.lease!.token
                }
              }
            : {})
        })
        expect(
          await scope.report(projectKey, {
            operationId: 'report-live',
            leaseId: run.lease!.leaseId,
            token: run.lease!.token,
            scopeId: run.scopeId,
            expectedEpoch: run.scopeEpoch,
            kind: 'test',
            mirrorToLiaison: false,
            summary: 'Live lease'
          })
        ).toMatchObject({ status: 'recorded' })
      } finally {
        close()
      }
    }
  )
})

describe('run-bound multi-project pipeline startup', () => {
  it.each([false, true])(
    'reads every granted member and retries a refused read with a fresh lease (legacy: %s)',
    async (legacy) => {
      const f = setup({
        catalog: async () => ({
          approved: [projectKey, 'project:p2'],
          detached: [],
          folders: [],
          groups: [],
          projects: [
            { id: 'p1', displayName: 'Service', sourceRepoIds: ['r1'] },
            { id: 'p2', displayName: 'Web', sourceRepoIds: ['r2'] }
          ],
          repos: [
            { id: 'r1', projectGroupId: null },
            { id: 'r2', projectGroupId: null }
          ],
          worktrees: [
            { id: 't1', repoId: 'r1', projectId: legacy ? null : 'p1' },
            { id: 't2', repoId: 'r2', projectId: legacy ? null : 'p2' }
          ]
        })
      })
      f.context.executionSnapshots.supportsScopeReads = true
      f.context.executionSnapshots.supportsScopeExecution = true
      f.ws.seedScope({
        projectKey,
        scopeId: 'ws-multi',
        members: ['1', '2'].map((id) => ({
          memberKey: `m${id}`,
          workspaceId: `worktree:t${id}`,
          hostId: id === '2' ? 'peer-web' : 'local',
          repoId: `r${id}`,
          label: id === '1' ? 'Service' : 'Web',
          kind: 'git',
          ownership: 'owned',
          remote: id === '2'
        }))
      })
      const input = { scopeId: 'ws-multi', pipelineId: 'feature', operationId: 'multi-start' }
      try {
        const opened = await f.openContextDb()
        const { engine } = buildRuntimeCoordinators(f.context, opened)
        const read = f.readState.getMockImplementation()!
        f.readState.mockImplementationOnce(read).mockRejectedValueOnce(new Error('scope_denied'))
        const refusal = engine.apply(projectKey, input)
        await expect(refusal).rejects.toThrow(
          `This workstream has a workspace Quirky wouldn't let Pipelines read for this run: "Web", so nothing was started. If it is in another project, start one run per project with "Run pipeline…" on a new workspace in each project.`
        )
        await expect(refusal).rejects.not.toThrow('scope_denied')
        expect(f.runs.getAppliedRun(projectKey, input.operationId)).toBeNull()
        const failedLease = f.readState.mock.calls[0]![0].scope!.leaseId
        expect(
          f.send.mock.calls.some(
            ([call]) => call.name === 'scope.release' && call.input.leaseId === failedLease
          )
        ).toBe(true)
        f.readState.mockClear()
        const run = await buildRuntimeCoordinators(f.context, opened).engine.apply(
          projectKey,
          input
        )
        expect(run.status).toBe('running')
        expect(run.lease!.leaseId).not.toBe(failedLease)
        expect(run.stages.discovery?.startingCommitByMember).toEqual({
          m1: 'b'.repeat(40),
          m2: 'b'.repeat(40)
        })
        expect(f.readState.mock.calls.map(([query]) => query)).toEqual(
          ['1', '2'].map((id) => ({
            projectKey,
            workspaceId: `worktree:t${id}`,
            hostId: id === '2' ? 'peer-web' : 'local',
            scope: {
              scopeId: run.scopeId,
              runId: run.runId,
              leaseId: run.lease!.leaseId,
              token: run.lease!.token
            }
          }))
        )
      } finally {
        f.close()
      }
    }
  )
})

describe('pipeline start outcome recovery', () => {
  it('pins what a version 2 start supplied, and leaves it out of a version 1 start', async () => {
    const { close, invoke, input } = setup()
    const requirements = {
      source: 'lab.objectives',
      id: 'search',
      revision: 'r1',
      digest: 'c'.repeat(64),
      snapshot: { id: 'search@r1', digest: null },
      criteria: [{ id: 'finds-words', stages: ['discovery'] }]
    }
    const start = async (version: string, startInput: object) =>
      z
        .object({ reference: z.object({ runId: z.string() }) })
        .parse(await invoke(`${version}runs.start`, startInput)).reference.runId
    try {
      const second = {
        ...input,
        acceptanceCriteria: 'Search finds whole words.',
        lineage: { purpose: 'replay', parentRunId: 'run_original' },
        requirements
      }
      const runId = await start('v2.', second)
      expect(await start('v2.', second)).toBe(runId)
      expect(await invoke('v2.runs.snapshot', { runId })).toMatchObject({
        snapshot: {
          lineage: { purpose: 'replay', parentRunId: 'run_original', parentAttempt: null },
          brief: { audience: 'worker', redacted: false },
          acceptanceCriteria: { audience: 'worker' },
          tracker: { namespace: 'quirky.issues', id: 'QRK-1' },
          members: [{ baseCommit: 'b'.repeat(40) }],
          requirements,
          mechanism: null
        }
      })

      await expect(start('', { ...second, operationId: 'op-old' })).rejects.toThrow()
      const old = await start('', { ...input, operationId: 'op-old', workspace: 'worktree:t2' })
      expect(await invoke('v2.runs.snapshot', { runId: old })).toMatchObject({
        snapshot: { lineage: { purpose: null }, acceptanceCriteria: null, requirements: null }
      })
    } finally {
      close()
    }
  })

  it('replays a lost acquisition reply under the same operation and finds its run', async () => {
    const { close, ws, send, invoke, input } = setup()
    try {
      ws.faults.failNextAcquireWithTimeout = true
      expect(await invoke('runs.start', input)).toMatchObject({
        status: 'refused',
        reason: 'start_failed'
      })
      expect(await invoke('operations.get', { operationId: input.operationId })).toMatchObject({
        status: 'missing'
      })
      const recovered = await invoke('runs.start', input)
      expect(recovered).toMatchObject({ status: 'committed' })
      expect(await invoke('operations.get', { operationId: input.operationId })).toEqual(recovered)
      const acquisitions = send.mock.calls.filter(([call]) => call.name === 'scope.acquire')
      expect(acquisitions).toHaveLength(2)
      expect(acquisitions[1]).toEqual(acquisitions[0])
    } finally {
      close()
    }
  })

  it.each([
    { reason: 'not_enabled', replay: false },
    { reason: 'incompatible', replay: false },
    { reason: 'not_enabled', replay: true },
    { reason: 'incompatible', replay: true }
  ] as const)(
    'records an unavailable scope provider refusal: $reason, replay: $replay',
    async ({ reason, replay }) => {
      const { close, runs, send, invoke, input } = setup()
      try {
        if (replay) {
          send.mockRejectedValueOnce(new Error('request failed before dispatch'))
          expect(await invoke('runs.start', input)).toMatchObject({
            status: 'refused',
            reason: 'start_failed'
          })
          expect(await invoke('operations.get', { operationId: input.operationId })).toMatchObject({
            status: 'missing'
          })
        }
        send.mockResolvedValueOnce({ available: false, reason })
        const refused = { status: 'refused', operationId: input.operationId, reason }
        expect(await invoke('runs.start', input)).toEqual(refused)
        expect(runs.getReceipt(projectKey, input.operationId, 'oneoff.start')).toMatchObject({
          status: 'refused',
          result: { status: 'refused', code: reason, reason }
        })
        expect(await invoke('operations.get', { operationId: input.operationId })).toEqual(refused)
        expect(await invoke('runs.start', input)).toEqual(refused)
        expect(runs.getActiveOneOffByWorkspace(projectKey, input.workspace)).toBeNull()
        // an interrupted start may hold the workspace, so it is taken again and given back first.
        expect(send.mock.calls.map(([call]) => call.name)).toEqual(
          replay
            ? ['scope.acquire', 'scope.acquire', 'scope.acquire', 'scope.release']
            : ['scope.acquire']
        )
      } finally {
        close()
      }
    }
  )

  it.each(['acquire', 'state'] as const)(
    'shares an expired replay with the original start still awaiting %s',
    async (waitingOn) => {
      const { close, runs, send, readState, invoke, input } = setup()
      const entered = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const originalSend = send.getMockImplementation()!
      const originalRead = readState.getMockImplementation()!
      if (waitingOn === 'acquire') {
        send.mockImplementation(async (request) => {
          if (request.name === 'scope.acquire') {
            entered.resolve()
            await resume.promise
          }
          return originalSend(request)
        })
      } else {
        readState.mockImplementation(async (request) => {
          entered.resolve()
          await resume.promise
          return originalRead(request)
        })
      }
      const original = invoke('runs.start', input)
      let replay: ReturnType<typeof invoke> | undefined
      try {
        await entered.promise
        expect(await invoke('operations.get', { operationId: input.operationId })).toMatchObject({
          status: 'pending'
        })
        replay = invoke('runs.start', {
          ...input,
          approval: { ...input.approval, expiresAt: 1 }
        })
        expect(await invoke('operations.get', { operationId: input.operationId })).toMatchObject({
          status: 'pending'
        })
        expect(runs.getReceipt(projectKey, input.operationId, 'oneoff.start')).toBeNull()
        resume.resolve()
        const committed = await original
        expect(committed).toMatchObject({ status: 'committed' })
        expect(await replay).toEqual(committed)
        expect(await invoke('operations.get', { operationId: input.operationId })).toEqual(
          committed
        )
        expect(await invoke('runs.start', input)).toEqual(committed)
        expect(
          send.mock.calls.filter(([request]) => request.name === 'scope.acquire')
        ).toHaveLength(1)
        expect(
          send.mock.calls.filter(([request]) => request.name === 'scope.release')
        ).toHaveLength(0)
      } finally {
        resume.resolve()
        await Promise.allSettled([original, replay])
        close()
      }
    }
  )

  it('replays a failure before opening the context database', async () => {
    const { close, openContextDb, invoke, input } = setup()
    try {
      openContextDb.mockRejectedValueOnce(new Error('database unavailable'))
      await expect(invoke('runs.start', input)).rejects.toThrow('database unavailable')
      expect(await invoke('operations.get', { operationId: input.operationId })).toMatchObject({
        status: 'missing'
      })
      expect(await invoke('runs.start', input)).toMatchObject({ status: 'committed' })
    } finally {
      close()
    }
  })

  it.each(['throw', 'refuse'])(
    'settles a failed apply after scope cleanup initially %ss',
    async (failure) => {
      const { close, runs, send, readState, invoke, input } = setup()
      try {
        readState.mockRejectedValue(new Error('workspace disconnected'))
        const original = send.getMockImplementation()!
        let releases = 0
        send.mockImplementation(async (call) => {
          if (call.name === 'scope.release') {
            releases++
            if (releases === 1) {
              if (failure === 'throw') {
                throw new Error('release reply lost')
              }
              return {
                available: true,
                result: {
                  status: 'refused',
                  operationId: call.input.operationId,
                  code: 'peer_unreachable',
                  reason: 'Try again'
                }
              }
            }
          }
          return original(call)
        })
        expect(await invoke('runs.start', input)).toMatchObject({
          status: 'refused',
          reason: 'start_failed'
        })
        expect(runs.getReceipt(projectKey, input.operationId, 'oneoff.start')).toBeNull()
        expect(await invoke('runs.start', input)).toMatchObject({
          status: 'refused',
          reason: 'Pipeline did not start. Try again.'
        })
        expect(await invoke('operations.get', { operationId: input.operationId })).toMatchObject({
          status: 'refused',
          reason: 'Pipeline did not start. Try again.'
        })
      } finally {
        close()
      }
    }
  )

  it.each([false, true])(
    'recovers a saved run before expiry and definition checks, losing apply receipt: %s',
    async (loseApply) => {
      const { db, close, runs, send, invoke, input } = setup()
      try {
        db.db.exec(`CREATE TEMP TRIGGER fail_receipts BEFORE INSERT ON effect_receipts
        WHEN NEW.kind = 'oneoff.start' ${loseApply ? "OR NEW.kind = 'engine.apply'" : ''}
        BEGIN SELECT RAISE(FAIL, 'receipt lost'); END`)
        expect(await invoke('runs.start', input)).toMatchObject({
          status: 'refused',
          reason: 'start_failed'
        })
        const saved = runs.getActiveOneOffByWorkspace(projectKey, input.workspace)
        expect(saved).not.toBeNull()
        db.db.exec('DROP TRIGGER fail_receipts')
        const recovered = await invoke('operations.get', { operationId: input.operationId })
        expect(recovered).toMatchObject({ status: 'committed', reference: { runId: saved?.runId } })
        expect(
          await invoke('runs.start', {
            ...input,
            approval: { ...input.approval, expiresAt: 1 },
            definition: { id: 'removed', revision: 1, digest: 'b'.repeat(64) }
          })
        ).toEqual(recovered)
        expect(send.mock.calls.filter(([call]) => call.name === 'scope.acquire')).toHaveLength(1)
      } finally {
        close()
      }
    }
  )

  it('records an expired approval as terminal only when no run was saved', async () => {
    const { close, send, invoke, input } = setup()
    try {
      const refused = await invoke('runs.start', {
        ...input,
        approval: { ...input.approval, expiresAt: 1 }
      })
      expect(refused).toMatchObject({ status: 'refused', reason: 'approval_expired' })
      expect(await invoke('operations.get', { operationId: input.operationId })).toEqual(refused)
      expect(await invoke('runs.start', input)).toEqual(refused)
      expect(send).not.toHaveBeenCalled()
    } finally {
      close()
    }
  })
})
