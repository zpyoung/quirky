import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectGroup } from '../../shared/project-groups'
import { normalizeFolderWorkspaces } from '../../shared/folder-workspaces'
import { archiveProjectGroupFolderWorkspace } from './project-group-folder-hooks'

const hash = (script: string): string => createHash('sha256').update(script).digest('hex')

describe('group folder archive', () => {
  it('never starts a changed or remote script and reports a missing approved folder', async () => {
    const root = await mkdtemp(join(tmpdir(), 'quirky-group-archive-test-'))
    try {
      const group = {
        ...createProjectGroup({ name: 'Project', tabOrder: 0, createdFrom: 'manual' }),
        folderScripts: { setup: '', archive: 'exit 42' }
      }
      const [workspace] = normalizeFolderWorkspaces(
        [{ id: 'workspace', projectGroupId: group.id, folderPath: root }],
        [group]
      )
      await expect(
        archiveProjectGroupFolderWorkspace(group, workspace, null, {
          approvedArchiveHash: hash('exit 0')
        })
      ).resolves.toEqual({ archiveHookSkipped: { reason: 'skipped' } })
      await expect(
        archiveProjectGroupFolderWorkspace(group, workspace, 'foreign-host', {
          approvedArchiveHash: hash('exit 42')
        })
      ).resolves.toEqual({ archiveHookSkipped: { reason: 'skipped' } })
      await expect(
        archiveProjectGroupFolderWorkspace(group, workspace, null, {
          approvedArchiveHash: hash('exit 0'),
          requireArchiveApproval: true
        })
      ).rejects.toThrow('The folder archive hook or its host changed')
      await expect(
        archiveProjectGroupFolderWorkspace(group, workspace, 'foreign-host', {
          approvedArchiveHash: hash('exit 42'),
          requireArchiveApproval: true
        })
      ).rejects.toThrow('The folder archive hook or its host changed')
      await expect(
        archiveProjectGroupFolderWorkspace(
          group,
          { ...workspace, folderPath: join(root, 'missing') },
          null,
          {
            approvedArchiveHash: hash('exit 42')
          }
        )
      ).resolves.toEqual({ archiveHookSkipped: { reason: 'checkout-missing' } })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
