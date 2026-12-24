import { describe, expect, it, vi } from 'vitest'
import { FakeWorkstreamsProvider } from '../contracts/fake-workstreams-provider'
import { scopeMemberSchema } from '../contracts/workstreams-scope-v1'
import { PipelineEngine } from '../engine/pipeline-engine'
import { PipelineRunStore } from '../engine/run-store'
import { createFakeScopePort } from '../engine/scope-port'
import { DefinitionLibrary } from '../library/definition-library'
import { PipelinesDb } from '../store/pipelines-db'

function setupDigest(outputs: Record<string, { exitCode: number; stderr: string }>) {
  const db = new PipelinesDb(':memory:', { inMemory: true })
  const library = new DefinitionLibrary(db, { persistFiles: false })
  const runs = new PipelineRunStore(db)
  const ws = new FakeWorkstreamsProvider({ nowMs: () => 1_700_000_000_000 })
  const scope = createFakeScopePort(ws)
  const head = 'a'.repeat(40)
  const engine = new PipelineEngine({
    runs,
    library,
    scope,
    nowMs: () => 1_700_000_000_000,
    gates: {
      async readWorkspaceState() {
        return {
          state: 'git',
          headOid: head,
          dirty: false,
          dirtyPaths: [],
          branch: 'feat/test',
          activeSessions: 0
        }
      },
      async runSnapshot(request) {
        const output = outputs[request.workspaceId]!
        return {
          status: 'completed',
          exitCode: output.exitCode,
          timedOut: false,
          stdout: '',
          stderr: output.stderr,
          headBefore: head,
          headAfter: head,
          sourceChanged: false,
          durationMs: 20
        }
      }
    }
  })
  ws.seedScope({
    scopeId: 'ws_digest',
    projectKey: 'project:p1',
    members: [
      member('workday-digest-service', 'git'),
      member('workday-digest-web', 'git'),
      member('home', 'folder')
    ]
  })
  return { db, runs, ws, scope, engine }
}

function member(memberKey: string, kind: 'git' | 'folder') {
  return scopeMemberSchema.parse({
    memberKey,
    workspaceId: `${kind === 'git' ? 'worktree' : 'folder'}:${memberKey}`,
    hostId: 'local',
    repoId: kind === 'git' ? memberKey : null,
    label: memberKey,
    kind,
    ownership: 'owned',
    remote: false
  })
}

describe('PipelineEngine Implement check that could not run', () => {
  // the run page in round 32 showed these two lines for the digest service and web projects.
  const noManifest =
    'ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND No package.json (or package.yaml, or package.json5) was found in "/private/var/folders/x5/07kj5yld16l9wd5p_v01h20c0000gp/T/quirky-plugin-snapshots/quirky.pipelines/638d6d6f-6226-4c61-a38d-8b85d09b57af".'
  const noVitest = 'sh: vitest: command not found'

  it('asks the owner once, uses no attempt, and moves on to Simplify when approved', async () => {
    const { db, engine, runs, scope, ws } = setupDigest({
      'worktree:workday-digest-service': { exitCode: 1, stderr: noManifest },
      'worktree:workday-digest-web': { exitCode: 1, stderr: noVitest }
    })
    const filed = vi.spyOn(scope, 'requestDecision')
    try {
      const run = await engine.apply('project:p1', {
        scopeId: 'ws_digest',
        pipelineId: 'feature',
        operationId: 'op-check-cannot-run',
        startStageId: 'implement'
      })
      const adv = await engine.advanceStage('project:p1', {
        runId: run.runId,
        stageId: 'implement'
      })
      expect(adv.outcome).toBe('needs-approval')
      const implement = runs.getRun('project:p1', run.runId)!.stages.implement!
      expect(implement.attempts).toBe(0)
      expect(implement.decisions).toHaveLength(1)
      expect(implement.gateResults.map((result) => [result.memberKey, result.outcome])).toEqual([
        ['workday-digest-service', 'unavailable'],
        ['workday-digest-web', 'unavailable'],
        ['home', 'unavailable']
      ])
      expect(implement.gateResults.some((result) => result.outcome === 'verified')).toBe(false)
      const body = filed.mock.lastCall?.[1].body ?? ''
      expect(body).toContain(
        'Quirky could not run "pnpm test" in these projects, so it did not see their tests pass.'
      )
      expect(body).toContain('workday-digest-service: ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND')
      expect(body).toContain('workday-digest-web: sh: vitest: command not found.')
      expect(body).toContain(
        'home: Isolated Git snapshot checks are unavailable on folder workspaces.'
      )

      ws.settleDecision({
        scopeId: 'ws_digest',
        decisionId: implement.decisions[0]!.decisionId,
        optionId: 'approve',
        text: null,
        settledBy: 'owner'
      })
      const changes = await createFakeScopePort(ws).changes('project:p1', { scopeId: 'ws_digest' })
      expect(await engine.handleScopeEvent('project:p1', changes.events.at(-1)!)).toBe(true)
      const after = runs.getRun('project:p1', run.runId)!
      expect(after.stages.implement!.passedBy).toBe('approved')
      expect(after.currentStageId).toBe('simplify')
    } finally {
      db.close()
    }
  })

  it('still fails the stage when another project ran its tests and they failed', async () => {
    const { db, engine, runs, scope } = setupDigest({
      'worktree:workday-digest-service': { exitCode: 1, stderr: noManifest },
      'worktree:workday-digest-web': {
        exitCode: 1,
        stderr: ' FAIL  src/week-goal.test.ts > clears the week goal when the week ends'
      }
    })
    const filed = vi.spyOn(scope, 'requestDecision')
    try {
      const run = await engine.apply('project:p1', {
        scopeId: 'ws_digest',
        pipelineId: 'feature',
        operationId: 'op-check-really-fails',
        startStageId: 'implement'
      })
      const adv = await engine.advanceStage('project:p1', {
        runId: run.runId,
        stageId: 'implement'
      })
      expect(adv.outcome).toBe('failed')
      const implement = runs.getRun('project:p1', run.runId)!.stages.implement!
      expect(implement.attempts).toBe(1)
      expect(implement.decisions).toEqual([])
      expect(filed).not.toHaveBeenCalled()
      expect(implement.gateResults.find((r) => r.memberKey === 'workday-digest-web')?.reason).toBe(
        'check_failed'
      )
    } finally {
      db.close()
    }
  })
})
