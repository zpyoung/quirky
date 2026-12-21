import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repo-types'
import {
  ProjectGroupCreate,
  ProjectGroupMoveProject,
  ProjectGroupUpdate
} from '../../shared/rpc-contract/repo-params'
import { wslMoveCutoverFixture as cutover } from '../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import {
  WslMoveProjectFencedError,
  loadWslMoveFence,
  resetWslMoveFenceForTests
} from '../persistence/moving-wsl-projects/wsl-move-scope-guard'
import { RuntimeProjectGroupController } from './runtime-project-group-controller'

describe('project group params', () => {
  it.each([
    [ProjectGroupCreate, { name: 123 }],
    [ProjectGroupUpdate, { groupId: 'group-1', updates: { isCollapsed: 'yes' } }],
    [ProjectGroupMoveProject, { repo: 'dup', groupId: null, repoHostId: 'not a host' }]
  ])('rejects malformed arguments %#', (schema, args) => {
    expect(schema.safeParse(args).success).toBe(false)
  })
})

describe('moving a project while a WSL move fences the local repo-1', () => {
  let userDataPath: string
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-project-group-'))
    loadWslMoveFence(userDataPath)
    seedWslMoveCutover(userDataPath, cutover('move-1', 'source-fenced'))
  })
  afterEach(() => {
    resetWslMoveFenceForTests()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  function createController(row: Pick<Repo, 'executionHostId'>) {
    const moveProjectToGroup = vi.fn(() => row)
    const controller = new RuntimeProjectGroupController({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a move reads only these store members.
      getStore: () => ({ moveProjectToGroup }) as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard reads the row's id and host.
      resolveRepo: async () => ({ id: 'repo-1', ...row }) as Repo,
      notifyReposChanged: vi.fn(),
      resolveFolderConnectionId: () => null,
      teardownFolderWorkspacePtys: vi.fn(),
      cleanupRemovedFolderWorkspaceState: vi.fn(),
      sleepFolderWorkspace: vi.fn()
    })
    return { controller, moveProjectToGroup }
  }

  it('still moves the SSH twin, which the move does not take', async () => {
    const { controller, moveProjectToGroup } = createController({ executionHostId: 'ssh:ssh-1' })
    await controller.moveProject('repo-1', 'group-1')
    expect(moveProjectToGroup).toHaveBeenCalled()
  })

  it('refuses the local twin', async () => {
    const { controller, moveProjectToGroup } = createController({ executionHostId: 'local' })
    await expect(controller.moveProject('repo-1', 'group-1')).rejects.toThrow(
      WslMoveProjectFencedError
    )
    expect(moveProjectToGroup).not.toHaveBeenCalled()
  })
})
