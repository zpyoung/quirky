import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type { OneOffCreateInput } from './workstream-one-off-create'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import { WorkstreamStore } from './workstream-store'

const WEB: WorkspaceKey = 'worktree:repo::/w/web'

function testPorts(root: string): WorkstreamPorts {
  return {
    workspaceDir: () => join(root, 'quirky', 'workspaces'),
    branchPrefix: () => Promise.resolve(null),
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
    readMemberEvidence: () =>
      Promise.resolve({ exists: true, dirtyFileCount: 0, unpushedCommitCount: 0, review: 'none' }),
    liveWorkerCount: () => 0
  }
}

const ONE_OFF_INPUT: OneOffCreateInput = {
  workspaceKey: WEB,
  hostId: 'local',
  workspaceLabel: 'fix-login-redirect',
  pipelineId: 'bug',
  pipelineName: 'Bug',
  goal: 'Fix the login redirect loop',
  tracker: null,
  startStageId: null,
  orchestratorAgent: 'claude',
  orchestratorModel: null,
  startedBy: { kind: 'user' }
}

describe('ordinary close and reopen refuse one-off runs', () => {
  let root: string
  let service: WorkstreamService

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-one-off-guards-'))
    service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: testPorts(root)
    })
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('refuses closeCommit on an active one-off and leaves it running', async () => {
    const run = await service.oneOff.create(ONE_OFF_INPUT)

    await expect(service.closeCommit(run.id, { removeWorkspaceKeys: [] })).rejects.toMatchObject({
      reason: 'one_off_use_stop'
    })

    const after = service.get(run.id).workstream
    expect(after.archivedAt).toBeNull()
    expect(after.oneOff?.outcome).toBeNull()
  })

  it('refuses to reopen an archived one-off', async () => {
    const run = await service.oneOff.create(ONE_OFF_INPUT)
    await service.oneOff.archive(run.id, 'stopped')

    await expect(service.reopen(run.id)).rejects.toMatchObject({
      reason: 'one_off_not_reopenable'
    })

    expect(service.get(run.id).workstream.archivedAt).not.toBeNull()
  })

  it('still closes an ordinary workstream through closeCommit', async () => {
    const ordinary = await service.create({ name: 'Checkout revamp', orchestratorAgent: 'claude' })

    const closed = await service.closeCommit(ordinary.id, { removeWorkspaceKeys: [] })

    expect(closed.archivedAt).not.toBeNull()
  })
})
