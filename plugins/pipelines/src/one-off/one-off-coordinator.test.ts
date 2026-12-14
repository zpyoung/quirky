import { describe, expect, it } from 'vitest'
import { FakeWorkstreamsProvider } from '../contracts/fake-workstreams-provider'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { DefinitionLibrary } from '../library/definition-library'
import { PipelinesDb } from '../store/pipelines-db'
import { PipelineEngine } from '../engine/pipeline-engine'
import { PipelineRunStore } from '../engine/run-store'
import { createFakeScopePort } from '../engine/scope-port'
import { OneOffCoordinator } from './one-off-coordinator'

function setupOneOff(customGates?: Partial<GateExecutionPorts>) {
  const db = new PipelinesDb(':memory:', { inMemory: true })
  const library = new DefinitionLibrary(db, { persistFiles: false })
  const runs = new PipelineRunStore(db)
  const ws = new FakeWorkstreamsProvider({ nowMs: () => 1_700_000_000_000 })
  const scope = createFakeScopePort(ws)
  const head = 'b'.repeat(40)
  const gates: GateExecutionPorts = {
    async readWorkspaceState(q) {
      if (q.workspaceId.startsWith('folder:')) {
        return { state: 'folder', activeSessions: 1 }
      }
      return {
        state: 'git',
        headOid: head,
        dirty: true,
        dirtyPaths: ['README.md'],
        branch: 'feat/oneoff',
        activeSessions: 2
      }
    },
    async runSnapshot() {
      return {
        status: 'completed',
        exitCode: 0,
        timedOut: false,
        stdout: 'ok',
        stderr: '',
        headBefore: head,
        headAfter: head,
        sourceChanged: false,
        durationMs: 15
      }
    },
    ...customGates
  }
  const engine = new PipelineEngine({ runs, library, scope, gates, nowMs: () => 1_700_000_000_000 })
  const coordinator = new OneOffCoordinator({
    runs,
    library,
    engine,
    scope,
    gates,
    nowMs: () => 1_700_000_000_000
  })
  return { db, library, runs, ws, engine, coordinator }
}

describe('OneOffCoordinator lifecycle and isolation invariants', () => {
  it('surfaces dirty-tree and live-agent warnings, blocks folder git-only pipelines, and prevents duplicate starts', async () => {
    const { db, coordinator, ws } = setupOneOff()

    const pre = await coordinator.preflight('project:p1', { workspaceId: 'worktree:wt-1' })
    expect(pre.dirtyFiles).toEqual(['README.md'])
    expect(pre.liveAgentSessions).toBe(2)
    expect(pre.warnings).toHaveLength(2)

    const folderPre = await coordinator.preflight('folder:f1', { workspaceId: 'folder:f1' })
    expect(folderPre.pipelines.find((p) => p.id === 'bug-fix')?.blockedReason).toBe('needs-git')

    const started = await coordinator.start('project:p1', {
      operationId: 'op-oo-1',
      workspaceId: 'worktree:wt-1',
      workspaceLabel: 'feat/oneoff',
      pipelineId: 'feature',
      goal: 'Ship login fix',
      startedBy: 'user'
    })
    expect(started.status).toBe('started')
    if (started.status !== 'started') {
      return
    }
    // Temporary restricted scope never appears in normal Workstream lists.
    expect(ws.listNormalWorkstreamIds()).toEqual([])

    // Duplicate start on same workspace is refused.
    const dup = await coordinator.start('project:p1', {
      operationId: 'op-oo-dup',
      workspaceId: 'worktree:wt-1',
      workspaceLabel: 'feat/oneoff',
      pipelineId: 'feature',
      goal: 'Another run',
      startedBy: 'user'
    })
    expect(dup).toMatchObject({ status: 'refused', code: 'one_off_run_active' })

    // Explicit stop archives one-off, preserves user workspace, and cannot be reopened.
    const stopped = await coordinator.stop('project:p1', started.run.runId)
    expect(stopped?.status).toBe('stopped')
    expect(stopped?.oneOff?.outcome).toBe('stopped')
    expect(stopped?.archivedAt).not.toBeNull()
    expect(ws.wasWorkspaceDeleted('worktree:wt-1')).toBe(false)
    expect(ws.reopenScope(started.run.scopeId)).toBe(false)
    db.close()
  })

  it('completes all-skipped one-off runs immediately without launching workers and archives on worktree removal', async () => {
    const { db, library, coordinator, engine, ws, runs } = setupOneOff()
    library.create('project:p1', {
      id: 'skip-all',
      name: 'Skip All',
      starter: 'blank',
      actor: 'owner'
    })
    const def = library.get('project:p1', 'skip-all')!
    library.saveDefinition('project:p1', {
      definition: {
        ...def.definition!,
        stages: [
          {
            ...def.definition!.stages[0]!,
            skipConditions: [{ kind: 'workspace-kind', value: 'folder' }]
          }
        ]
      },
      expectedRevision: def.revision,
      actor: 'owner'
    })

    const skipped = await coordinator.start('folder:f1', {
      operationId: 'op-all-skip',
      workspaceId: 'folder:f1',
      workspaceLabel: 'Plain Folder',
      pipelineId: 'skip-all',
      goal: 'No-op on folder',
      startedBy: 'user',
      skipFacts: { diffLines: null, changedFiles: null, hasFolderMember: true }
    })
    expect(skipped.status).toBe('started')
    if (skipped.status === 'started') {
      expect(skipped.run.status).toBe('completed')
      expect(skipped.run.oneOff?.outcome).toBe('finished')
      expect(skipped.run.archivedAt).not.toBeNull()
    }

    // Worktree removal event archives an active one-off with outcome 'worktree-removed'.
    const active = await coordinator.start('project:p1', {
      operationId: 'op-rm',
      workspaceId: 'worktree:wt-rm',
      workspaceLabel: 'temp-branch',
      pipelineId: 'feature',
      goal: 'Watch worktree removal',
      startedBy: 'user'
    })
    expect(active.status).toBe('started')
    if (active.status === 'started') {
      ws.removeMember(active.run.scopeId, 'primary')
      const changes = await createFakeScopePort(ws).changes('project:p1', {
        scopeId: active.run.scopeId
      })
      await engine.handleScopeEvent('project:p1', changes.events.at(-1)!)
      const archived = runs.getRun('project:p1', active.run.runId)!
      expect(archived.status).toBe('stopped')
      expect(archived.oneOff?.outcome).toBe('worktree-removed')
    }
    db.close()
  })
})
