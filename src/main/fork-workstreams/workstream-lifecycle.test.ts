import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import { WorkstreamStore } from './workstream-store'

const WEB: WorkspaceKey = 'worktree:repo::/w/web'

class FlakyStore extends WorkstreamStore {
  failNextSave = false

  override save(workstream: Workstream): Promise<void> {
    if (this.failNextSave) {
      this.failNextSave = false
      return Promise.reject(new Error('disk full'))
    }
    return super.save(workstream)
  }
}

describe('WorkstreamLifecycle close', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-lifecycle-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('completes a retried close after the first attempt removed the worktree but failed to persist', async () => {
    const store = new FlakyStore(join(root, 'profile', 'workstreams'))
    const onDisk = new Set<string>([WEB])
    const ports: WorkstreamPorts = {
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
      removeMember: (member) => {
        if (!onDisk.delete(member.workspaceKey)) {
          return Promise.reject(new OrchestrationError('selector_not_found', 'selector_not_found'))
        }
        return Promise.resolve()
      },
      memberExists: (member) => Promise.resolve(onDisk.has(member.workspaceKey)),
      repoIdentity: ({ repoId, hostId }) => Promise.resolve(`repo:${repoId}@${hostId}`),
      sessionWorkspace: () => Promise.resolve(null),
      attachDestination: () => Promise.reject(new Error('not used')),
      readMemberEvidence: () =>
        Promise.resolve({
          exists: true,
          dirtyFileCount: 0,
          unpushedCommitCount: 0,
          review: 'merged'
        }),
      liveWorkerCount: () => 0
    }
    const service = new WorkstreamService({ store, ports })
    const created = await service.create({ name: 'Checkout tax', orchestratorAgent: 'claude' })
    await service.registerOwnedMember(created.id, {
      hostId: 'local',
      workspaceKey: WEB,
      branch: 'b'
    })

    store.failNextSave = true
    await expect(service.closeCommit(created.id, { removeWorkspaceKeys: [WEB] })).rejects.toThrow(
      'disk full'
    )
    expect(onDisk.has(WEB)).toBe(false)
    const afterFailure = service.get(created.id).workstream
    expect(afterFailure.archivedAt).toBeNull()
    expect(afterFailure.members.map((member) => member.workspaceKey)).toEqual([WEB])

    const closed = await service.closeCommit(created.id, { removeWorkspaceKeys: [WEB] })

    expect(closed.archivedAt).not.toBeNull()
    expect(closed.members).toEqual([])
  })
})
