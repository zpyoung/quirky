import { describe, expect, it } from 'vitest'
import type { Context } from '@quirky/plugin-sdk'
import { WorkstreamClose } from '../domain/workstream-close'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { WorkstreamsDb } from '../store/workstreams-db'

describe('Workstreams fault injection: idempotency, races, stale answers, crashes, and safe close recovery', () => {
  it('handles duplicate creates, simultaneous workspace claims, mid-launch crash, and bounded orchestrator restart loop', async () => {
    const db = new WorkstreamsDb(':memory:')
    let failLaunch = true
    const sessions: Context['sessions'] = {
      async launch() {
        if (failLaunch) {
          return { status: 'refused', code: 'launch_failed', reason: 'Agent binary crashed' }
        }
        return {
          status: 'started',
          sessionId: `sess_${Math.random().toString(16).slice(2, 8)}`,
          surface: 'chat',
          agent: 'claude',
          model: null,
          startedAt: new Date().toISOString()
        }
      },
      async stop() {
        return { status: 'stopped' }
      },
      async inspect() {
        return {
          found: true,
          state: 'ended',
          workspaceId: null,
          hostId: 'local',
          waitingReason: null
        }
      },
      async setTitle() {
        return { ok: true }
      },
      async agents() {
        return { agents: [] }
      },
      async list() {
        return { sessions: [] }
      },
      async send() {
        return { status: 'refused', code: 'not_found', reason: 'unused' }
      }
    }
    const workspaces: Context['workspaces'] = {
      async createFolder(input) {
        return {
          status: 'created',
          workspaceId: `quirky.workstreams:folder:${input.name}`,
          hostId: 'local',
          path: `/home/${input.name}`,
          createdFiles: ['brief.md', 'plan.md', 'log.md']
        }
      },
      async deleteFolder() {
        return { status: 'deleted' }
      },
      async createWorktree() {
        return { status: 'refused', code: 'creation_failed', reason: 'unused' }
      },
      async removeWorktree() {
        return { status: 'removed' }
      },
      async inspect() {
        return {
          exists: true,
          kind: 'folder',
          reachable: true,
          branch: null,
          headOid: null,
          dirty: null,
          dirtyPaths: [],
          unpushedCommits: null,
          merged: null,
          activeSessions: 0
        }
      },
      async readFile() {
        return { found: false }
      },
      async writeFile() {
        return { status: 'written', sha256: 'a'.repeat(64) }
      },
      async copyFile() {
        return { status: 'refused', code: 'not_found', reason: 'unused' }
      }
    }

    const lifecycle = new WorkstreamLifecycle(db, { workspaces, sessions })
    const coord = new WorkstreamCoordination(db, { workspaces, sessions })

    // Mid-launch crash leaves recoverable stopped state with visible reason
    const first = await lifecycle.create({
      operationId: 'dup-op-1',
      projectKey: 'project:p1',
      name: 'Crash Test',
      attachedWorkspaces: [
        { workspaceId: 'worktree:wt-shared', hostId: 'local', label: 'Shared', isFolder: false }
      ]
    })
    expect(first.status).toBe('created')
    if (first.status !== 'created') {
      return
    }
    await lifecycle.whenIdle()
    const stopped = db.getWorkstream('project:p1', first.workstream.id)
    expect(stopped?.status).toBe('stopped')
    expect(stopped?.stopReason).toContain('Agent binary crashed')

    // Duplicate create with same operationId returns exact original receipt
    const dup = await lifecycle.create({
      operationId: 'dup-op-1',
      projectKey: 'project:p1',
      name: 'Crash Test',
      attachedWorkspaces: [
        { workspaceId: 'worktree:wt-shared', hostId: 'local', label: 'Shared', isFolder: false }
      ]
    })
    expect(dup).toEqual(first)

    // Competing workstream claiming the same workspace is refused atomically
    const competing = await lifecycle.create({
      operationId: 'competing-op',
      projectKey: 'project:p1',
      name: 'Competing',
      attachedWorkspaces: [
        { workspaceId: 'worktree:wt-shared', hostId: 'local', label: 'Shared', isFolder: false }
      ]
    })
    expect(competing).toMatchObject({ status: 'refused', code: 'workspace_claimed' })

    // Bounded orchestrator restarts: 3 succeed, 4th hits cap and transitions to stopped
    failLaunch = false
    for (let i = 1; i <= 3; i += 1) {
      const restarted = await coord.restartOrchestrator({
        operationId: `restart-${i}`,
        projectKey: 'project:p1',
        workstreamId: first.workstream.id
      })
      expect(restarted.ok).toBe(true)
      const crashed = db.getWorkstream('project:p1', first.workstream.id)!
      crashed.status = 'stopped'
      crashed.revision += 1
      db.updateWorkstreamCas(crashed, crashed.revision - 1)
    }
    const capped = await coord.restartOrchestrator({
      operationId: 'restart-4',
      projectKey: 'project:p1',
      workstreamId: first.workstream.id
    })
    expect(capped).toMatchObject({ ok: false, code: 'restart_cap_reached' })
    db.close()
  })

  it('enforces liaison fallback, standing-rule precedent, owner floors, and exactly-once phone/desktop answers', async () => {
    const db = new WorkstreamsDb(':memory:')
    const lifecycle = new WorkstreamLifecycle(db, {})
    const decisions = new WorkstreamDecisions(db, {})
    const created = await lifecycle.create({
      operationId: 'dec-ws-1',
      projectKey: 'project:p1',
      name: 'Liaison Test',
      liaisonEnabled: true
    })
    expect(created.status).toBe('created')
    if (created.status !== 'created') {
      return
    }
    const wsId = created.workstream.id

    // Irreversible floor routes straight to owner even when liaison is enabled
    const irr = await decisions.requestDecision({
      operationId: 'dec-irr',
      projectKey: 'project:p1',
      workstreamId: wsId,
      question: 'Drop staging schema?',
      floor: 'irreversible',
      options: [
        { id: 'yes', label: 'Drop' },
        { id: 'no', label: 'Keep' }
      ],
      requestedBy: 'orchestrator'
    })
    expect(irr.ok).toBe(true)
    if (!irr.ok) {
      return
    }
    expect(irr.decision.state).toBe('waiting-on-you')
    // Liaison cannot settle an irreversible decision
    expect(
      await decisions.settleDecision({
        projectKey: 'project:p1',
        workstreamId: wsId,
        decisionId: irr.decision.id,
        optionId: 'no',
        actor: 'liaison',
        role: 'liaison',
        precedentId: 'rule_none'
      })
    ).toMatchObject({ ok: false, code: 'owner_required' })

    // Owner answers from phone; duplicate desktop answer is rejected
    expect(
      await decisions.settleDecision({
        projectKey: 'project:p1',
        workstreamId: wsId,
        decisionId: irr.decision.id,
        optionId: 'no',
        actor: 'phone',
        role: 'owner'
      })
    ).toMatchObject({ ok: true })
    expect(
      await decisions.settleDecision({
        projectKey: 'project:p1',
        workstreamId: wsId,
        decisionId: irr.decision.id,
        optionId: 'yes',
        actor: 'desktop',
        role: 'owner'
      })
    ).toMatchObject({ ok: false, code: 'already_settled' })

    // Routine decision goes to liaison; liaison must cite a real standing rule
    const routine = await decisions.requestDecision({
      operationId: 'dec-routine',
      projectKey: 'project:p1',
      workstreamId: wsId,
      question: 'Use vitest or node:test?',
      requestedBy: 'orchestrator'
    })
    expect(routine.ok && routine.decision.state).toBe('awaiting-liaison')
    const rule = decisions.addRule({
      projectKey: 'project:p1',
      workstreamId: wsId,
      text: 'Prefer vitest for unit suites.',
      actor: 'owner'
    })
    if (routine.ok && rule.ok) {
      expect(
        await decisions.settleDecision({
          projectKey: 'project:p1',
          workstreamId: wsId,
          decisionId: routine.decision.id,
          text: 'Use vitest',
          actor: 'liaison',
          role: 'liaison',
          precedentId: rule.rule.id
        })
      ).toMatchObject({ ok: true })
    }
    db.close()
  })

  it('rejects changed Git evidence on closeCommit and retries partial removal without repeating succeeded deletes', async () => {
    const db = new WorkstreamsDb(':memory:')
    let headOid = 'a'.repeat(40)
    let failSecondRemoval = true
    const removeCalls: string[] = []
    const workspaces: Context['workspaces'] = {
      async createFolder(input) {
        return {
          status: 'created',
          workspaceId: `quirky.workstreams:folder:${input.name}`,
          hostId: 'local',
          path: `/home/${input.name}`,
          createdFiles: []
        }
      },
      async deleteFolder() {
        return { status: 'deleted' }
      },
      async createWorktree(input) {
        return {
          status: 'created',
          workspaceId: `worktree:${input.repoId}`,
          hostId: 'local',
          branch: input.branch,
          path: `/wt/${input.repoId}`
        }
      },
      async removeWorktree(input) {
        removeCalls.push(input.workspaceId)
        if (input.workspaceId === 'worktree:repo-2' && failSecondRemoval) {
          return { status: 'refused', code: 'removal_failed', reason: 'EIO transient error' }
        }
        return { status: 'removed' }
      },
      async inspect(input) {
        return {
          exists: true,
          kind: input.workspaceId.includes('folder') ? 'folder' : 'git',
          reachable: true,
          branch: 'ws/close-test',
          headOid,
          dirty: false,
          dirtyPaths: [],
          unpushedCommits: 0,
          merged: true,
          activeSessions: 0
        }
      },
      async readFile() {
        return { found: false }
      },
      async writeFile() {
        return { status: 'written', sha256: 'a'.repeat(64) }
      },
      async copyFile() {
        return { status: 'refused', code: 'not_found', reason: 'unused' }
      }
    }

    const lifecycle = new WorkstreamLifecycle(db, { workspaces })
    const closer = new WorkstreamClose(db, { workspaces })
    const created = await lifecycle.create({
      operationId: 'close-ws-1',
      projectKey: 'project:p1',
      name: 'Close Test',
      initialRepos: [{ repoId: 'repo-1' }, { repoId: 'repo-2' }]
    })
    expect(created.status).toBe('created')
    if (created.status !== 'created') {
      return
    }
    const wsId = created.workstream.id
    const preview1 = await closer.preview({ projectKey: 'project:p1', workstreamId: wsId })
    expect(preview1.ok).toBe(true)
    if (!preview1.ok) {
      return
    }
    const ownedKeys = preview1.preview.members
      .filter((m) => m.preselectedRemove)
      .map((m) => m.memberKey)
    expect(ownedKeys).toHaveLength(2)

    // Mutate HEAD between preview and commit -> MUST refuse!
    headOid = 'b'.repeat(40)
    expect(
      await closer.commit({
        operationId: 'close-op-stale-git',
        projectKey: 'project:p1',
        workstreamId: wsId,
        previewId: preview1.preview.previewId,
        removeMemberKeys: ownedKeys
      })
    ).toMatchObject({ status: 'refused', code: 'unsafe_removal' })

    // Fresh preview -> repo-1 deletes, repo-2 fails -> partial_failure (not archived!)
    const preview2 = await closer.preview({ projectKey: 'project:p1', workstreamId: wsId })
    expect(preview2.ok).toBe(true)
    if (!preview2.ok) {
      return
    }
    const partial = await closer.commit({
      operationId: 'close-op-partial',
      projectKey: 'project:p1',
      workstreamId: wsId,
      previewId: preview2.preview.previewId,
      removeMemberKeys: ownedKeys
    })
    expect(partial.status).toBe('partial_failure')
    expect(removeCalls).toEqual(['worktree:repo-1', 'worktree:repo-2'])

    // Retry with fresh preview -> ONLY repo-2 remains; repo-1 is NEVER removed twice!
    failSecondRemoval = false
    const preview3 = await closer.preview({ projectKey: 'project:p1', workstreamId: wsId })
    expect(preview3.ok).toBe(true)
    if (!preview3.ok) {
      return
    }
    const remainingKeys = preview3.preview.members
      .filter((m) => m.preselectedRemove)
      .map((m) => m.memberKey)
    expect(remainingKeys).toHaveLength(1)
    const finalClose = await closer.commit({
      operationId: 'close-op-final',
      projectKey: 'project:p1',
      workstreamId: wsId,
      previewId: preview3.preview.previewId,
      removeMemberKeys: remainingKeys
    })
    expect(finalClose.status).toBe('archived')
    expect(removeCalls).toEqual(['worktree:repo-1', 'worktree:repo-2', 'worktree:repo-2'])
    db.close()
  })
})
