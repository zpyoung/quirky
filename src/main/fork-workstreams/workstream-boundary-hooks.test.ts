import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import { WorkstreamStore } from './workstream-store'

function testPorts(root: string): WorkstreamPorts {
  return {
    workspaceDir: () => join(root, 'quirky', 'workspaces'),
    branchPrefix: () => Promise.resolve('you'),
    fetchTracker: () => Promise.resolve(null),
    ensureProjectGroup: () => Promise.resolve('group-1'),
    createFolderWorkspace: () => Promise.resolve({ id: 'fw-1' }),
    removeFolderWorkspace: () => Promise.resolve(),
    mintOrchestratorSessionId: (agent) => `${agent}_session_1`,
    createRun: () => 'run_1',
    launchOrchestrator: () => Promise.resolve(),
    stopOrchestrator: () => Promise.resolve(),
    removeMember: () => Promise.resolve(),
    memberExists: () => Promise.resolve(true),
    repoIdentity: ({ repoId, hostId }) => Promise.resolve(`repo:${repoId}@${hostId}`),
    sessionWorkspace: () => Promise.resolve(null),
    attachDestination: () => Promise.reject(new Error('not used')),
    readMemberEvidence: () => Promise.reject(new Error('not used')),
    liveWorkerCount: () => 0
  }
}

describe('workstream boundary hooks', () => {
  let root: string
  let service: WorkstreamService

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-boundary-hooks-'))
    service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: testPorts(root)
    })
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('counts a worktree on the branch base or one of its -N siblings as inside', async () => {
    const created = await service.create({ name: 'One', orchestratorAgent: 'claude' })
    const hooks = service.workerHooks()
    const at = (branch: string) => ({ hostId: 'local', worktreeId: 'repo::/w/x', branch })

    expect(hooks.isInsideWorkstream(created.id, at(created.branchBase))).toBe(true)
    expect(hooks.isInsideWorkstream(created.id, at(`${created.branchBase}-3`))).toBe(true)
    expect(hooks.isInsideWorkstream(created.id, at(`${created.branchBase}-fix`))).toBe(false)
    expect(hooks.isInsideWorkstream(created.id, at('main'))).toBe(false)
  })

  it('approves unasked worker starts only once the user opts in, and only in a repo it holds', async () => {
    const created = await service.create({ name: 'One', orchestratorAgent: 'claude' })
    await service.registerOwnedMember(created.id, {
      hostId: 'local',
      workspaceKey: 'worktree:repo::/w/api',
      branch: null
    })
    const hooks = service.workerHooks()
    const sameRepo = { hostId: 'local', worktreeId: 'repo::/w/elsewhere' }

    expect(hooks.approvesWorkerStartWithoutAsking(created.id, sameRepo)).toBe(false)
    await service.updateSettings(created.id, { autoApproveWorkerStarts: true })
    expect(hooks.approvesWorkerStartWithoutAsking(created.id, sameRepo)).toBe(true)
    expect(
      hooks.approvesWorkerStartWithoutAsking(created.id, {
        hostId: 'local',
        worktreeId: 'other-repo::/w/a'
      })
    ).toBe(false)
    expect(
      hooks.approvesWorkerStartWithoutAsking(created.id, {
        hostId: 'ssh:box',
        worktreeId: 'repo::/w/a'
      })
    ).toBe(false)
  })

  // the preamble is fixed at launch, so a running orchestrator learns of the change only by signal
  it('tells the orchestrator when the user changes whether it may mark PRs ready', async () => {
    const created = await service.create({ name: 'One', orchestratorAgent: 'claude' })
    const sent: { kind: string; summary: string; target: string }[] = []
    service.setSignalHandler((_id, signal, target) =>
      sent.push({ kind: signal.kind, summary: signal.summary, target })
    )

    await service.updateSettings(created.id, { markReadyAfterQa: true })
    await service.updateSettings(created.id, { markReadyAfterQa: true })
    await service.updateSettings(created.id, { markReadyAfterQa: false })

    expect(sent.map((entry) => entry.kind)).toEqual(['settings-changed', 'settings-changed'])
    expect(sent[0]).toMatchObject({ target: 'orchestrator' })
    expect(sent[0].summary).toContain('Never merge')
  })
})
