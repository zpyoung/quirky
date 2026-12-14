import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { WorkflowOrigin } from '../../shared/issues/workflows/workflow-run-types'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import { WorkstreamStore } from './workstream-store'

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

describe('todos added by a workflow step', () => {
  const origin: WorkflowOrigin = {
    stepKey: 'wfr_1/feed',
    attempt: 1,
    lineage: { runId: 'wfr_1', stepId: 'feed', depth: 1 }
  }
  let root: string
  let service: WorkstreamService

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-workflow-todos-'))
    service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: testPorts(root)
    })
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('adds one todo per step key and returns the first on a second add', async () => {
    const created = await service.create({ name: 'One', orchestratorAgent: 'claude' })

    await service.addTodo(created.id, { text: 'QRK-1 a', by: 'user', origin })
    const again = await service.addTodo(created.id, { text: 'QRK-1 a', by: 'user', origin })

    expect(again.todos).toMatchObject([{ text: 'QRK-1 a', origin }])
    expect(service.workflow.findTodoByOrigin(origin.stepKey)?.todo.id).toBe(again.todos[0].id)
  })

  it('keeps todos without an origin separate from the keyed one', async () => {
    const created = await service.create({ name: 'One', orchestratorAgent: 'claude' })

    await service.addTodo(created.id, { text: 'plain', by: 'user' })
    const withKeyed = await service.addTodo(created.id, { text: 'keyed', by: 'user', origin })

    expect(withKeyed.todos.map((todo) => todo.text)).toEqual(['plain', 'keyed'])
  })
})
