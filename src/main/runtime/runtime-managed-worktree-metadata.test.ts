import { describe, expect, it, vi } from 'vitest'
import type { DiffComment } from '../../shared/diff-comment-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../shared/worktree/types'
import { updateRuntimeManagedWorktreeMetadata } from './runtime-managed-worktree-metadata'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'
import type { RuntimeStore } from './runtime-store-contract'

describe('updateRuntimeManagedWorktreeMetadata', () => {
  it('merges review changes into the resolved host’s notes, not its twin’s notes', async () => {
    const worktree = {
      id: 'repo-1::/workspace/app',
      repoId: 'repo-1',
      hostId: 'ssh:build-box',
      path: '/workspace/app',
      instanceId: 'instance-1'
    } as unknown as ResolvedWorktree
    const note = (id: string, body: string): DiffComment => ({
      id,
      body,
      worktreeId: worktree.id,
      filePath: 'app.ts',
      lineNumber: 1,
      createdAt: 1,
      side: 'modified'
    })
    const otherDevice = note('phone', 'their note')
    const edited = note('edit', 'new')
    const setWorktreeMeta = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the update only reads these store members.
    const store = {
      getRepos: () => [],
      getWorktreeMetaForHost: (_id: string, hostId: string) =>
        hostId === 'ssh:build-box'
          ? { diffComments: [note('edit', 'old'), otherDevice, note('removed', 'remove me')] }
          : { diffComments: [note('twin', 'wrong host')] },
      setWorktreeMeta
    } as unknown as RuntimeStore
    const ports = {
      resolveWorktree: vi.fn(async () => worktree),
      validateParent: vi.fn(),
      invalidateResolved: vi.fn(),
      invalidateScan: vi.fn(),
      notifyChanged: vi.fn(),
      sleepWorktree: vi.fn(async () => undefined),
      showWorktree: vi.fn(async () => worktree as unknown as Worktree)
    }

    await updateRuntimeManagedWorktreeMetadata({
      selector: `id:${worktree.id}`,
      updates: { diffCommentChanges: { upsert: [edited], remove: ['removed'] } },
      store,
      ports
    })

    expect(setWorktreeMeta).toHaveBeenCalledExactlyOnceWith(
      hostWorktreeTarget({ id: worktree.id, hostId: 'ssh:build-box' }),
      { diffComments: [edited, otherDevice] }
    )
  })

  describe('a folder workspace removed while its resolution was in flight (#22712)', () => {
    const folderRepo = { id: 'repo-1', path: '/workspace/app', displayName: 'app', kind: 'folder' }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the update only reads id, repoId, hostId and instanceId.
    const worktree = {
      id: 'repo-1::/workspace/app::workspace:0b6f6d2e-1c1d-4c55-9a51-3f1c0f4f2a10',
      repoId: 'repo-1',
      hostId: 'local',
      path: '/workspace/app',
      instanceId: 'instance-1'
    } as unknown as ResolvedWorktree

    function run(meta: Partial<WorktreeMeta> | undefined) {
      const setWorktreeMeta = vi.fn()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the update only reads these store members.
      const store = {
        getRepos: () => [folderRepo],
        getWorktreeMeta: () => meta,
        getWorktreeMetaForHost: () => meta,
        setWorktreeMeta
      } as unknown as RuntimeStore
      const result = updateRuntimeManagedWorktreeMetadata({
        selector: `id:${worktree.id}`,
        updates: { lastActivityAt: 2 },
        store,
        ports: {
          resolveWorktree: vi.fn(async () => worktree),
          validateParent: vi.fn(),
          invalidateResolved: vi.fn(),
          invalidateScan: vi.fn(),
          notifyChanged: vi.fn(),
          sleepWorktree: vi.fn(async () => undefined),
          showWorktree: vi.fn(async () => worktree as unknown as Worktree)
        }
      })
      return { result, setWorktreeMeta }
    }

    it('refuses to recreate the removed workspace as a blank row', async () => {
      const { result, setWorktreeMeta } = run(undefined)

      await expect(result).rejects.toThrow('selector_not_found')
      expect(setWorktreeMeta).not.toHaveBeenCalled()
    })

    it('still writes to a folder workspace that exists', async () => {
      const { result, setWorktreeMeta } = run({ instanceId: 'instance-1' })

      await result
      expect(setWorktreeMeta).toHaveBeenCalledWith(
        hostWorktreeTarget({ id: worktree.id, hostId: 'local' }),
        { lastActivityAt: 2 }
      )
    })
  })

  describe('archive and tags', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the update only reads id, repoId, hostId and instanceId.
    const worktree = {
      id: 'repo-1::/workspace/app',
      repoId: 'repo-1',
      hostId: 'local',
      path: '/workspace/app',
      instanceId: 'instance-1'
    } as unknown as ResolvedWorktree

    function run(
      updates: Parameters<typeof updateRuntimeManagedWorktreeMetadata>[0]['updates'],
      options: { existing?: Partial<WorktreeMeta>; sleep?: () => Promise<unknown> } = {}
    ) {
      const setWorktreeMeta = vi.fn()
      const assignWorktreeTags = vi.fn(
        (current: string[] | undefined, change: { add?: string[]; remove?: string[] }) => [
          ...(current ?? []),
          ...(change.add ?? [])
        ]
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the update only reads these store members.
      const store = {
        getRepos: () => [],
        getWorktreeMeta: () => options.existing,
        getWorktreeMetaForHost: () => options.existing,
        setWorktreeMeta,
        assignWorktreeTags
      } as unknown as RuntimeStore
      const sleepWorktree = vi.fn(options.sleep ?? (async () => undefined))
      const onWarning = vi.fn()
      const result = updateRuntimeManagedWorktreeMetadata({
        selector: `id:${worktree.id}`,
        updates: { ...updates, onWarning },
        store,
        ports: {
          resolveWorktree: vi.fn(async () => worktree),
          validateParent: vi.fn(),
          invalidateResolved: vi.fn(),
          invalidateScan: vi.fn(),
          notifyChanged: vi.fn(),
          sleepWorktree,
          showWorktree: vi.fn(async () => worktree as unknown as Worktree)
        }
      })
      return { result, setWorktreeMeta, sleepWorktree, onWarning, assignWorktreeTags }
    }

    it('puts the worktree to sleep after saving the archive flag', async () => {
      const { result, setWorktreeMeta, sleepWorktree } = run({ isArchived: true })
      await result

      expect(setWorktreeMeta).toHaveBeenCalledWith(expect.anything(), { isArchived: true })
      expect(sleepWorktree).toHaveBeenCalledWith(worktree.id)
      expect(setWorktreeMeta.mock.invocationCallOrder[0]).toBeLessThan(
        sleepWorktree.mock.invocationCallOrder[0]
      )
    })

    it('keeps the flag and reports archive_sleep_failed when the sleep fails', async () => {
      const { result, setWorktreeMeta, onWarning } = run(
        { isArchived: true },
        {
          sleep: async () => {
            throw new Error('stuck')
          }
        }
      )
      await result

      expect(setWorktreeMeta).toHaveBeenCalledWith(expect.anything(), { isArchived: true })
      expect(onWarning).toHaveBeenCalledWith('archive_sleep_failed')
    })

    it('does not sleep again for an already archived worktree, nor wake one on unarchive', async () => {
      const again = run({ isArchived: true }, { existing: { isArchived: true } })
      await again.result
      expect(again.sleepWorktree).not.toHaveBeenCalled()

      const unarchive = run({ isArchived: false }, { existing: { isArchived: true } })
      await unarchive.result
      expect(unarchive.sleepWorktree).not.toHaveBeenCalled()
    })

    it('writes the tags the catalog resolves for addTags and removeTags', async () => {
      const { result, setWorktreeMeta, assignWorktreeTags } = run(
        { addTags: ['urgent'], removeTags: ['old'] },
        { existing: { tags: ['keep'] } }
      )
      await result

      expect(assignWorktreeTags).toHaveBeenCalledWith(['keep'], {
        add: ['urgent'],
        remove: ['old']
      })
      expect(setWorktreeMeta).toHaveBeenCalledWith(expect.anything(), {
        tags: ['keep', 'urgent']
      })
    })
  })
})
