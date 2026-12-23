import { describe, expect, it } from 'vitest'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { WorkstreamsScopeProvider } from '../providers/scope-provider'
import { WorkstreamsDb } from '../store/workstreams-db'

describe('one-off Pipeline scopes for path-based workspace IDs', () => {
  it.each([
    {
      projectKey: 'project:digest',
      workspaceId:
        'worktree:64f3ca8d-bbf8-4480-be4f-6809d5beb5a6::/Users/owner/Quirky/workspaces/digest/main',
      hostId: 'local'
    },
    {
      projectKey: 'project:digest',
      workspaceId: 'worktree:ssh:builder:repo::/Users/builder/workspaces/digest/main',
      hostId: 'ssh:builder'
    },
    {
      projectKey: 'folder:notes/team',
      workspaceId: 'folder:notes/team',
      hostId: 'local'
    }
  ])(
    'acquires, replays and starts work in $workspaceId',
    async ({ projectKey, workspaceId, hostId }) => {
      const db = new WorkstreamsDb(':memory:')
      const openProvider = () =>
        new WorkstreamsScopeProvider(
          db,
          new WorkstreamLifecycle(db, {}),
          new WorkstreamCoordination(db, {}),
          new WorkstreamDecisions(db, {}),
          {}
        )
      const request = {
        mode: 'restricted-one-off',
        operationId: 'issue-pipeline-start',
        workspaceId,
        hostId,
        workspaceLabel: 'Digest',
        goal: 'Fix the digest',
        workerLimit: 1
      }
      try {
        const scope = openProvider()
        const acquired = await scope.acquire(projectKey, 'quirky.pipelines', request)
        expect(acquired.status).toBe('acquired')
        if (acquired.status !== 'acquired') {
          throw new Error('Expected an acquired scope')
        }
        const member = acquired.snapshot.members[0]!
        expect(member.workspaceId).toBe(workspaceId)
        expect(member.hostId).toBe(hostId)
        expect(member.kind).toBe(workspaceId.startsWith('folder:') ? 'folder' : 'git')
        expect(member.remote).toBe(hostId !== 'local')
        const reopened = openProvider()
        expect(await reopened.acquire(projectKey, 'quirky.pipelines', request)).toEqual(acquired)
        expect(reopened.get(projectKey, { scopeId: acquired.snapshot.scopeId })).toEqual({
          found: true,
          snapshot: acquired.snapshot
        })
        const worker = await reopened.startWorker(projectKey, {
          operationId: 'issue-pipeline-worker',
          leaseId: acquired.lease.leaseId,
          token: acquired.lease.token,
          scopeId: acquired.snapshot.scopeId,
          expectedEpoch: acquired.snapshot.lifecycleEpoch,
          expectedMembershipRevision: acquired.snapshot.membershipRevision,
          memberKey: member.memberKey,
          hostId,
          role: 'work',
          agent: 'claude',
          prompt: request.goal,
          interactive: false
        })
        expect(worker.status).toBe('started')
        if (worker.status !== 'started') {
          throw new Error('Expected a started worker')
        }
        const saved = db.getWorkstream(projectKey, acquired.snapshot.scopeId)
        expect(saved?.members[0]?.workspaceId).toBe(workspaceId)
        expect(saved?.sessions).toContainEqual(
          expect.objectContaining({ sessionId: worker.sessionId, memberKey: member.memberKey })
        )
        expect(db.listWorkstreams(projectKey, { includeRestricted: true })).toHaveLength(1)
      } finally {
        db.close()
      }
    }
  )
})
