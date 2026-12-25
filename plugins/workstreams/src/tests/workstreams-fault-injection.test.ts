import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@quirky/plugin-sdk'
import { applyOwnerResolutions } from '../domain/workstream-approval-sync'
import { WorkstreamClose } from '../domain/workstream-close'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamDecisions } from '../domain/workstream-decisions'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { WorkstreamsDb } from '../store/workstreams-db'
import { OwnerApprovalBrokerFake } from './owner-approval-broker-fake'
import { fixture } from './workstream-job-fixture'

const deliveringSessions: Pick<Context['sessions'], 'send'> = {
  send: async () => ({ status: 'sent' })
}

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
      async startChat() {
        return { status: 'refused', code: 'chat_unsupported', reason: 'unused' }
      },
      async readChat() {
        return { found: false }
      },
      async readReply() {
        return { found: false }
      },
      async continueChat() {
        return { status: 'refused', code: 'continue_failed', reason: 'unused' }
      },
      async accessSupport() {
        return {
          isolated: false,
          readOnlyTools: null,
          filesOutsideWorkspace: 'not-denied',
          reason: 'unused'
        }
      },
      async agents() {
        return { agents: [] }
      },
      async list() {
        return { sessions: [] }
      },
      async send() {
        return { status: 'refused', code: 'not_found', reason: 'unused' }
      },
      receipt: vi.fn(),
      draftLoop: vi.fn(),
      loopStart: vi.fn()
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
      },
      createBareWorktree: vi.fn(),
      discardPreview: vi.fn(),
      discardWorktree: vi.fn()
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
    const decisions = new WorkstreamDecisions(db, { sessions: deliveringSessions })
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
    // without a liaison session and a standing rule, nobody but the owner could answer
    const seated = db.getWorkstream('project:p1', wsId)!
    seated.liaisonSessionId = 'liaison-session'
    db.updateWorkstreamCas(seated, seated.revision)
    const rule = decisions.addRule({
      projectKey: 'project:p1',
      workstreamId: wsId,
      text: 'Prefer vitest for unit suites.',
      actor: 'owner'
    })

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

    // Routine decision goes to a running liaison; liaison must cite a real standing rule
    const ws = db.getWorkstream('project:p1', wsId)!
    ws.liaisonSessionId = 'liaison'
    db.updateWorkstreamCas(ws, ws.revision)
    const routine = await decisions.requestDecision({
      operationId: 'dec-routine',
      projectKey: 'project:p1',
      workstreamId: wsId,
      question: 'Use vitest or node:test?',
      requestedBy: 'orchestrator'
    })
    expect(routine.ok && routine.decision.state).toBe('awaiting-liaison')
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
      },
      createBareWorktree: vi.fn(),
      discardPreview: vi.fn(),
      discardWorktree: vi.fn()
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

const projectKey = 'folder:digest'

async function approvalFixture() {
  const db = new WorkstreamsDb(':memory:')
  const created = await new WorkstreamLifecycle(db, {}).create({
    operationId: 'create',
    projectKey,
    name: 'Compare weeks',
    liaisonEnabled: false,
    launchOrchestrator: false
  })
  if (created.status !== 'created') {
    throw new Error('Could not create test workstream')
  }
  const workstreamId = created.workstream.id
  const broker = new OwnerApprovalBrokerFake()
  // a new instance per call stands in for a restarted worker
  const worker = () =>
    new WorkstreamDecisions(db, { ownerApprovals: broker, sessions: deliveringSessions })
  const request = (operationId = 'compare') =>
    worker().requestDecision({
      operationId,
      projectKey,
      workstreamId,
      question: 'What should the week page compare?',
      requestedBy: 'coordinator'
    })
  const sync = (cursor?: string, acknowledge?: typeof broker.acknowledge) =>
    applyOwnerResolutions({
      db,
      decisions: worker(),
      ownerApprovals: broker,
      acknowledge,
      projectKey,
      cursor,
      shouldStop: () => false
    })
  const decisions = () => db.getWorkstream(projectKey, workstreamId)!.decisions
  const settledEvents = () =>
    db.listScopeEvents(projectKey).events.filter((event) => event.kind === 'scope.decision.settled')
      .length
  return { db, broker, workstreamId, worker, request, sync, decisions, settledEvents }
}

async function filed(f: Awaited<ReturnType<typeof approvalFixture>>, operationId?: string) {
  const result = await f.request(operationId)
  if (!result.ok) {
    throw new Error(result.reason)
  }
  return result.decision
}

describe('Workstreams owner question recovery', () => {
  it('sends a saved question once after the host takes it but the reply is lost', async () => {
    const f = await approvalFixture()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const submit = f.broker.submit
    f.broker.submit = async (input) => {
      await submit(input)
      throw new Error('workstream_sync_deadline')
    }
    const decision = await filed(f)
    expect(decision).toMatchObject({ state: 'waiting-on-you', approvalId: null })
    f.broker.submit = submit
    await f.worker().dispatchOpenQuestions(projectKey)
    expect(f.decisions()).toMatchObject([{ id: decision.id, approvalId: `oa:${decision.id}` }])
    expect(f.broker.shown).toEqual([decision.id])
    log.mockRestore()
    f.db.close()
  })

  it('acknowledges an answer once it is saved, and one nothing can apply', async () => {
    const f = await approvalFixture()
    const decision = await filed(f)
    f.broker.answer(projectKey, decision.id)

    expect(await f.sync(undefined, f.broker.acknowledge)).toMatchObject({ settled: 1 })
    expect(f.broker.acknowledged).toHaveLength(1)

    const second = await filed(f, 'second')
    f.broker.answer(projectKey, second.id)
    await f.worker().settleDecision({
      projectKey,
      workstreamId: f.workstreamId,
      decisionId: second.id,
      actor: 'owner',
      role: 'owner'
    })
    expect(await f.sync(undefined, f.broker.acknowledge)).toMatchObject({ settled: 0 })
    expect(f.broker.acknowledged).toHaveLength(2)
    f.db.close()
  })

  it('reads an answer again when acknowledging it fails', async () => {
    const f = await approvalFixture()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const decision = await filed(f)
    f.broker.answer(projectKey, decision.id)

    const lost = await f.sync(undefined, async () => {
      throw new Error('workstream_sync_deadline')
    })
    expect(lost).toMatchObject({ cursor: null, settled: 1 })
    await f.sync(lost.cursor ?? undefined, f.broker.acknowledge)
    expect(f.broker.acknowledged).toHaveLength(1)
    expect(f.settledEvents()).toBe(1)
    log.mockRestore()
    f.db.close()
  })

  it('resumes the same decision when the worker dies before or after submitting', async () => {
    const f = await approvalFixture()
    const commit = f.db.updateWorkstreamCas.bind(f.db)
    const spy = vi.spyOn(f.db, 'updateWorkstreamCas').mockImplementationOnce(() => {
      throw new Error('killed before the intent was saved')
    })
    await expect(f.request()).rejects.toThrow('killed before')
    expect(f.broker.shown).toEqual([])
    spy.mockImplementationOnce(commit).mockImplementationOnce(() => {
      throw new Error('killed before the approval id was saved')
    })
    await expect(f.request()).rejects.toThrow('killed before the approval id')
    spy.mockRestore()
    const [saved] = f.decisions()
    const decision = await filed(f)
    expect(decision).toMatchObject({ id: saved!.id, approvalId: `oa:${saved!.id}` })
    expect(f.decisions()).toHaveLength(1)
    expect(f.broker.shown).toEqual([decision.id])
    f.db.close()
  })

  it('applies a replayed answer once when the worker dies before saving its cursor', async () => {
    const f = await approvalFixture()
    const decision = await filed(f)
    f.broker.answer(projectKey, decision.id)
    expect(await f.sync()).toMatchObject({ settled: 1, cursor: '1.1' })
    expect(await f.sync()).toMatchObject({ settled: 0 })
    expect(f.settledEvents()).toBe(1)
    f.db.close()
  })

  it('asks once more after a host restart and reads the new host from the start', async () => {
    const f = await approvalFixture()
    const first = await filed(f)
    f.broker.answer(projectKey, first.id)
    const { cursor } = await f.sync()
    const second = await filed(f, 'days')
    f.broker.restart()
    expect(await f.sync(cursor!)).toMatchObject({ cursor: null })
    await f.worker().dispatchOpenQuestions(projectKey)
    await f.worker().dispatchOpenQuestions(projectKey)
    expect(f.broker.shown).toEqual([first.id, second.id, second.id])
    expect(
      f.db
        .getWorkstream(projectKey, f.workstreamId)!
        .activity.filter((entry) => entry.payload?.delivery === 'unconfirmed')
    ).toHaveLength(1)
    f.broker.answer(projectKey, second.id)
    expect(await f.sync(cursor!)).toMatchObject({ settled: 1, cursor: '2.1' })
    expect(f.settledEvents()).toBe(2)
    f.db.close()
  })

  it('asks a reopened decision once and ignores the answer to its earlier opening', async () => {
    const f = await approvalFixture()
    const decision = await filed(f)
    f.broker.answer(projectKey, decision.id)
    await f.sync()
    f.worker().reopenDecision({ projectKey, workstreamId: f.workstreamId, decisionId: decision.id })
    await f.worker().dispatchOpenQuestions(projectKey)
    await f.worker().dispatchOpenQuestions(projectKey)
    expect(f.broker.shown).toEqual([decision.id, `${decision.id}:g1`])
    expect(await f.sync()).toMatchObject({ settled: 0 })
    expect(f.decisions()[0]?.state).toBe('waiting-on-you')
    f.broker.answer(projectKey, `${decision.id}:g1`)
    expect(await f.sync()).toMatchObject({ settled: 1 })
    // reopening retracted the first answer from the feed.
    expect(f.settledEvents()).toBe(1)
    f.db.close()
  })

  async function reopenedByPreviousRelease(f: Awaited<ReturnType<typeof approvalFixture>>) {
    const decision = await filed(f)
    const stored = (edit: (entry: typeof decision) => void) => {
      const ws = f.db.getWorkstream(projectKey, f.workstreamId)!
      const entry = ws.decisions[0]!
      edit(entry)
      delete entry.submitOperationId
      delete entry.lifecycleEpoch
      f.db.updateWorkstreamCas(ws, ws.revision)
    }
    stored(() => {})
    f.broker.answer(projectKey, decision.id)
    // settling saves the plain card's withdraw receipt
    expect(await f.sync()).toMatchObject({ settled: 1 })
    stored((entry) => {
      entry.state = 'waiting-on-you'
      entry.answerText = null
      entry.answeredBy = null
      entry.answeredAt = null
      entry.reopenCount += 1
    })
    f.broker.restart()
    await f.broker.submit({
      operationId: `decision:${decision.id}:1:ask`,
      projectKey,
      correlationId: decision.id,
      question: decision.question,
      batchWindowMs: 0
    })
    return decision
  }

  it('replaces the card the previous release showed for a reopened decision', async () => {
    const f = await approvalFixture()
    const decision = await reopenedByPreviousRelease(f)
    await f.worker().dispatchOpenQuestions(projectKey)
    await f.worker().dispatchOpenQuestions(projectKey)
    expect(f.broker.shown).toEqual([decision.id, decision.id, `${decision.id}:g1`])
    expect(() => f.broker.answer(projectKey, decision.id)).toThrow('No open question')
    f.broker.answer(projectKey, `${decision.id}:g1`)
    expect(await f.sync()).toMatchObject({ settled: 1 })
    f.db.close()
  })

  it.each(['settled in the panel', 'closed'])(
    'withdraws the card of a decision reopened by the previous release when it is %s',
    async (ending) => {
      const f = await approvalFixture()
      const decision = await reopenedByPreviousRelease(f)
      if (ending === 'closed') {
        const closer = new WorkstreamClose(f.db, { ownerApprovals: f.broker })
        const preview = await closer.preview({ projectKey, workstreamId: f.workstreamId })
        if (!preview.ok) {
          throw new Error(preview.reason)
        }
        await closer.commit({
          operationId: 'close',
          projectKey,
          workstreamId: f.workstreamId,
          previewId: preview.preview.previewId,
          removeMemberKeys: []
        })
      } else {
        await f.worker().settleDecision({
          projectKey,
          workstreamId: f.workstreamId,
          decisionId: decision.id,
          text: 'From the panel.',
          actor: 'owner',
          role: 'owner'
        })
      }
      expect(() => f.broker.answer(projectKey, decision.id)).toThrow('No open question')
      f.db.close()
    }
  )

  it('asks an open question again when its stopped workstream is reopened', async () => {
    const f = await approvalFixture()
    const decision = await filed(f)
    f.broker.answer(projectKey, decision.id)
    const ws = f.db.getWorkstream(projectKey, f.workstreamId)!
    ws.status = 'stopped'
    f.db.updateWorkstreamCas(ws, ws.revision)
    await new WorkstreamLifecycle(f.db, {}).reopen({ projectKey, workstreamId: f.workstreamId })
    // the answer given before the reopen belongs to the old epoch
    expect(await f.sync()).toMatchObject({ settled: 0, cursor: '1.1' })
    await f.worker().dispatchOpenQuestions(projectKey)
    await f.worker().dispatchOpenQuestions(projectKey)
    expect(f.broker.shown).toEqual([decision.id, `${decision.id}:g1`])
    f.broker.answer(projectKey, `${decision.id}:g1`)
    expect(await f.sync()).toMatchObject({ settled: 1 })
    expect(f.settledEvents()).toBe(1)
    f.db.close()
  })

  it('withdraws the unanswered card from before a reopen', async () => {
    const f = await approvalFixture()
    const decision = await filed(f)
    const ws = f.db.getWorkstream(projectKey, f.workstreamId)!
    ws.status = 'stopped'
    f.db.updateWorkstreamCas(ws, ws.revision)
    await new WorkstreamLifecycle(f.db, {}).reopen({ projectKey, workstreamId: f.workstreamId })
    await f.worker().dispatchOpenQuestions(projectKey)
    expect(() => f.broker.answer(projectKey, decision.id)).toThrow('No open question')
    f.db.close()
  })

  async function reopenedStopped(f: Awaited<ReturnType<typeof approvalFixture>>) {
    const decision = await filed(f)
    const ws = f.db.getWorkstream(projectKey, f.workstreamId)!
    ws.status = 'stopped'
    f.db.updateWorkstreamCas(ws, ws.revision)
    await new WorkstreamLifecycle(f.db, {}).reopen({ projectKey, workstreamId: f.workstreamId })
    return decision
  }

  it.each(['settled in the panel', 'closed'])(
    'withdraws the card from before a reopen when it is %s before the next tick',
    async (ending) => {
      const f = await approvalFixture()
      const decision = await reopenedStopped(f)
      if (ending === 'closed') {
        const closer = new WorkstreamClose(f.db, { ownerApprovals: f.broker })
        const preview = await closer.preview({ projectKey, workstreamId: f.workstreamId })
        if (!preview.ok) {
          throw new Error(preview.reason)
        }
        await closer.commit({
          operationId: 'close',
          projectKey,
          workstreamId: f.workstreamId,
          previewId: preview.preview.previewId,
          removeMemberKeys: []
        })
      } else {
        await f.worker().settleDecision({
          projectKey,
          workstreamId: f.workstreamId,
          decisionId: decision.id,
          text: 'From the panel.',
          actor: 'owner',
          role: 'owner'
        })
      }
      expect(() => f.broker.answer(projectKey, decision.id)).toThrow('No open question')
      f.db.close()
    }
  )

  it('holds the new opening back until the earlier card is withdrawn', async () => {
    const f = await approvalFixture()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const decision = await reopenedStopped(f)
    vi.spyOn(f.broker, 'withdraw').mockRejectedValueOnce(new Error('workstream_sync_deadline'))
    await f.worker().dispatchOpenQuestions(projectKey)
    expect(f.broker.shown).toEqual([decision.id])
    expect(f.decisions()).toMatchObject([{ approvalId: null, unsentReason: 'unreachable' }])
    await f.worker().dispatchOpenQuestions(projectKey)
    expect(f.broker.shown).toEqual([decision.id, `${decision.id}:g1`])
    expect(() => f.broker.answer(projectKey, decision.id)).toThrow('No open question')
    log.mockRestore()
    f.db.close()
  })

  it('leaves no pending question behind when a revoked grant refuses it', async () => {
    const f = await approvalFixture()
    f.broker.revoked = true
    await expect(f.request()).rejects.toThrow('scope_denied')
    expect(f.decisions()).toEqual([])
    f.broker.revoked = false
    const decision = await filed(f)
    expect(f.broker.shown).toEqual([decision.id])
    f.db.close()
  })

  it('refuses a first request, storing nothing, when the host has no owner inbox', async () => {
    const f = await approvalFixture()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    f.broker.submit = async () => {
      throw new Error('owner_approvals_unavailable')
    }
    await expect(f.request()).rejects.toThrow('owner_approvals_unavailable')
    expect(f.decisions()).toEqual([])
    log.mockRestore()
    f.db.close()
  })

  it('does not report a host loss when two asks of a new question overlap', async () => {
    const f = await approvalFixture()
    const submit = f.broker.submit
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let asks = 0
    f.broker.submit = async (input) => {
      asks += 1
      const first = asks === 1
      const result = await submit(input)
      if (first) {
        await held
      }
      return result
    }
    const requesting = f.request()
    await vi.waitFor(() => expect(asks).toBe(1))
    await f.worker().dispatchOpenQuestions(projectKey)
    release()
    await requesting
    expect(
      f.db
        .getWorkstream(projectKey, f.workstreamId)!
        .activity.filter((entry) => entry.payload?.delivery === 'unconfirmed')
    ).toEqual([])
    f.db.close()
  })

  it('files a shared request again after a refusal discarded it', async () => {
    const f = await approvalFixture()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    f.broker.revoked = true
    const results = await Promise.allSettled([f.request('a'), f.request('b')])
    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
    f.broker.revoked = false
    const decision = await filed(f, 'b')
    expect(f.decisions()).toMatchObject([{ id: decision.id }])
    expect(f.broker.shown).toEqual([decision.id])
    log.mockRestore()
    f.db.close()
  })

  it('returns a passed decision to the liaison when the owner cannot be asked', async () => {
    const f = await approvalFixture()
    const ws = f.db.getWorkstream(projectKey, f.workstreamId)!
    ws.liaisonEnabled = true
    ws.liaisonSessionId = 'liaison'
    f.db.updateWorkstreamCas(ws, ws.revision)
    new WorkstreamDecisions(f.db, {}).addRule({
      projectKey,
      workstreamId: ws.id,
      text: 'Prefer the smaller change.',
      actor: 'owner'
    })
    const decision = await filed(f)
    const pass = () =>
      f.worker().passToOwner({
        operationId: 'pass',
        projectKey,
        workstreamId: ws.id,
        decisionId: decision.id
      })
    f.broker.revoked = true
    await expect(pass()).rejects.toThrow('scope_denied')
    expect(f.decisions()).toMatchObject([{ state: 'awaiting-liaison', approvalId: null }])
    f.broker.revoked = false
    expect(await pass()).toMatchObject({ ok: true, decision: { state: 'waiting-on-you' } })
    expect(await pass()).toMatchObject({ ok: true })
    expect(f.broker.shown).toEqual([decision.id])
    f.db.close()
  })
})

type JobFixture = Awaited<ReturnType<typeof fixture>>

function editWorkstream(
  f: JobFixture,
  edit: (ws: NonNullable<ReturnType<WorkstreamsDb['getWorkstream']>>) => void
) {
  const ws = f.db.getWorkstream(f.projectKey, f.ws.id)!
  edit(ws)
  f.db.updateWorkstreamCas(ws, ws.revision)
}

async function liaisonFixture(liaisonSessionId: string | null) {
  const f = await fixture()
  editWorkstream(f, (ws) => {
    ws.liaisonEnabled = true
    ws.liaisonSessionId = liaisonSessionId
  })
  return f
}

describe('Workstreams liaison questions', () => {
  it.each([
    { liaison: 'was never started', sessionId: null },
    { liaison: 'session has ended', sessionId: 'liaison' }
  ])('asks the owner directly when the liaison $liaison', async ({ sessionId }) => {
    const f = await liaisonFixture(sessionId)
    f.send.mockResolvedValue({ status: 'refused', code: 'not_found', reason: 'No such session.' })
    const decisionId = await f.request()
    expect(f.submit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ correlationId: decisionId })
    )
    expect(f.db.getWorkstream(f.projectKey, f.ws.id)?.decisions).toMatchObject([
      { id: decisionId, state: 'waiting-on-you', approvalId: `approval:${decisionId}` }
    ])
  })

  it('tells a running liaison once and lets it pass the question to the owner', async () => {
    const f = await liaisonFixture('liaison')
    const decisionId = await f.request()
    await f.tick()
    expect(f.send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        sessionId: 'liaison',
        prompt: expect.stringContaining('What should the week page compare?')
      })
    )
    expect(f.submit).not.toHaveBeenCalled()
    expect(await f.call('workstreams_decision_pass', { id: f.ws.id, decisionId })).toMatchObject({
      ok: true,
      value: { decision: { state: 'waiting-on-you' } }
    })
    expect(f.submit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ correlationId: decisionId })
    )
  })

  it.each(['is turned off', 'does not answer in time'])(
    'moves a waiting question to the owner once the liaison %s',
    async (reason) => {
      const f = await liaisonFixture('liaison')
      const decisionId = await f.request()
      editWorkstream(f, (ws) => {
        if (reason === 'is turned off') {
          ws.liaisonEnabled = false
          ws.liaisonSessionId = null
        } else {
          ws.decisions[0]!.requestedAt -= 180_000
        }
      })
      await f.tick()
      expect(f.submit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ correlationId: decisionId })
      )
    }
  )

  it('asks the owner a liaison question left open by a close and withdraws that card once answered', async () => {
    const f = await liaisonFixture('liaison')
    const decisionId = await f.request()
    const target = { projectKey: f.projectKey, workstreamId: f.ws.id }
    const closer = new WorkstreamClose(f.db, { ownerApprovals: f.context.ownerApprovals })
    const preview = await closer.preview(target)
    if (!preview.ok) {
      throw new Error(preview.reason)
    }
    const closed = await closer.commit({
      ...target,
      operationId: 'close',
      previewId: preview.preview.previewId,
      removeMemberKeys: []
    })
    expect(closed.status).toBe('archived')
    expect(await new WorkstreamLifecycle(f.db, {}).reopen(target)).toMatchObject({ ok: true })
    await f.tick()
    expect(f.submit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ correlationId: `${decisionId}:g1` })
    )
    await f.call('workstreams_decision_settle', {
      id: f.ws.id,
      decisionId,
      optionId: 'counts'
    })
    expect(f.withdraw).toHaveBeenLastCalledWith({
      projectKey: f.projectKey,
      correlationId: `${decisionId}:g1`
    })
  })
})
