import type { Context } from '@quirky/plugin-sdk'
import { expect, it, vi } from 'vitest'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { readWorkstreamProgress } from '../domain/workstream-progress'
import { WorkstreamsDb } from '../store/workstreams-db'

it('lets an archived worktree attach elsewhere and reopening says who has it without taking earlier claims', async () => {
  const db = new WorkstreamsDb(':memory:')
  try {
    const lifecycle = new WorkstreamLifecycle(db, {})
    const created = await lifecycle.create({
      operationId: 'original',
      projectKey: 'project:one',
      name: 'work merges',
      attachedWorkspaces: ['first', 'deleted-later'].map((workspaceId) => ({
        workspaceId,
        hostId: 'local',
        label: workspaceId,
        isFolder: false
      }))
    })
    const newer = await lifecycle.create({
      operationId: 'new',
      projectKey: 'project:one',
      name: 'new workstream'
    })
    if (created.status !== 'created' || newer.status !== 'created') {
      throw new Error('Could not create workstreams')
    }
    const archived = created.workstream
    archived.status = 'archived'
    db.updateWorkstreamCas(archived, archived.revision)
    expect(
      lifecycle.attachMember({
        projectKey: newer.workstream.projectKey,
        workstreamId: newer.workstream.id,
        expectedRevision: newer.workstream.revision,
        workspaceId: 'deleted-later',
        hostId: 'local',
        label: 'worktree',
        isFolder: false
      })
    ).toMatchObject({ ok: true })
    db.releaseWorkspaceClaim('first', archived.id)
    expect(
      await lifecycle.reopen({ projectKey: archived.projectKey, workstreamId: archived.id })
    ).toMatchObject({
      ok: false,
      code: 'workspace_claimed',
      reason: expect.stringContaining(`new workstream (${newer.workstream.id})`)
    })
    expect(db.findWorkspaceHolder('first')).toBeNull()
    expect(db.findWorkspaceHolder('deleted-later')).toBe(newer.workstream.id)
    expect(db.getWorkstream(archived.projectKey, archived.id)?.status).toBe('archived')
  } finally {
    db.close()
  }
})

it('creates a new workstream with a worktree held only by an archived workstream', async () => {
  const db = new WorkstreamsDb(':memory:')
  try {
    const lifecycle = new WorkstreamLifecycle(db, {})
    const member = {
      workspaceId: 'finished-worktree',
      hostId: 'local',
      label: 'Finished',
      isFolder: false
    }
    const original = await lifecycle.create({
      operationId: 'old',
      projectKey: 'project:one',
      name: 'archived workstream',
      attachedWorkspaces: [member]
    })
    if (original.status !== 'created') {
      throw new Error(original.reason)
    }
    original.workstream.status = 'archived'
    db.updateWorkstreamCas(original.workstream, original.workstream.revision)
    const created = await lifecycle.create({
      operationId: 'new',
      projectKey: 'project:one',
      name: 'new workstream',
      attachedWorkspaces: [member]
    })
    expect(created.status).toBe('created')
    if (created.status !== 'created') {
      throw new Error(created.reason)
    }
    expect(db.findWorkspaceHolder(member.workspaceId)).toBe(created.workstream.id)
    expect(
      await lifecycle.reopen({ projectKey: 'project:one', workstreamId: original.workstream.id })
    ).toMatchObject({
      ok: false,
      code: 'workspace_claimed',
      reason: expect.stringContaining(created.workstream.name)
    })
  } finally {
    db.close()
  }
})

it.each(['scope_denied', 'missing'])(
  'reopens after the owner deletes a worktree (%s), keeping the gone member visible',
  async (failure) => {
    const db = new WorkstreamsDb(':memory:')
    const inspect = vi.fn<Context['workspaces']['inspect']>(async () => {
      if (failure === 'scope_denied') {
        throw new Error('scope_denied')
      }
      return {
        exists: false,
        reachable: true,
        kind: 'missing',
        branch: null,
        headOid: null,
        dirty: null,
        dirtyPaths: [],
        unpushedCommits: null,
        merged: null,
        activeSessions: 0
      }
    })
    try {
      const lifecycle = new WorkstreamLifecycle(db, {})
      const created = await lifecycle.create({
        operationId: 'original',
        projectKey: 'project:one',
        name: 'work merges',
        attachedWorkspaces: [
          {
            workspaceId: 'deleted-worktree',
            hostId: 'local',
            label: 'deleted worktree',
            isFolder: false
          }
        ]
      })
      if (created.status !== 'created') {
        throw new Error(created.reason)
      }
      const archived = created.workstream
      archived.status = 'archived'
      db.updateWorkstreamCas(archived, archived.revision)
      const { reopenWorkstreamRecord } = await import('../domain/workstream-membership')
      const workspaces = { inspect }
      const result = await reopenWorkstreamRecord(db, { workspaces }, Date.now, {
        projectKey: archived.projectKey,
        workstreamId: archived.id
      })
      expect(result).toMatchObject({
        ok: true,
        workstream: { status: 'active', members: archived.members }
      })
      if (!result.ok) {
        throw new Error(result.reason)
      }
      expect(
        (await readWorkstreamProgress({ workspaces }, result.workstream)).members
      ).toMatchObject([{ workspace: 'missing' }])
      expect(db.findWorkspaceHolder('deleted-worktree')).toBeNull()
      inspect.mockRejectedValue(new Error('peer_offline'))
      result.workstream.status = 'archived'
      db.updateWorkstreamCas(result.workstream, result.workstream.revision)
      await expect(
        reopenWorkstreamRecord(db, { workspaces }, Date.now, {
          projectKey: archived.projectKey,
          workstreamId: archived.id
        })
      ).rejects.toThrow('peer_offline')
    } finally {
      db.close()
    }
  }
)

it.each(['catalog-failed', 'worktree-ungranted', 'folder-listed-denied'] as const)(
  'does not release live member claims on reopen: %s',
  async (state) => {
    const db = new WorkstreamsDb(':memory:')
    try {
      const isFolder = state === 'folder-listed-denied'
      const workspaceId = `${isFolder ? 'folder' : 'worktree'}:member`
      const created = await new WorkstreamLifecycle(db, {}).create({
        operationId: 'original',
        projectKey: 'project:one',
        name: 'work merges',
        attachedWorkspaces: [
          {
            workspaceId,
            hostId: 'local',
            label: 'Member',
            isFolder,
            repoId: isFolder ? null : 'repo'
          }
        ]
      })
      if (created.status !== 'created') {
        throw new Error(created.reason)
      }
      const archived = created.workstream
      archived.status = 'archived'
      db.updateWorkstreamCas(archived, archived.revision)
      const inspect = vi.fn<Context['workspaces']['inspect']>(async () => {
        throw new Error('scope_denied')
      })
      const catalog = vi.fn<Context['projects']['catalog']>(async () => {
        if (state === 'catalog-failed') {
          throw new Error('peer_offline')
        }
        return {
          approved: ['project:one'],
          projects: [{ id: 'other', displayName: 'Other', sourceRepoIds: ['repo'] }],
          folders: isFolder ? [{ id: 'member', name: 'Member', projectGroupId: null }] : [],
          worktrees: isFolder ? [] : [{ id: 'member', repoId: 'repo', projectId: 'other' }],
          repos: [],
          groups: [],
          detached: []
        }
      })
      const { reopenWorkstreamRecord } = await import('../domain/workstream-membership')
      const ports = { projects: { catalog }, workspaces: { inspect } }
      const input = { projectKey: archived.projectKey, workstreamId: archived.id }
      if (state === 'catalog-failed') {
        await expect(reopenWorkstreamRecord(db, ports, Date.now, input)).rejects.toThrow(
          'peer_offline'
        )
        expect(db.getWorkstream(input.projectKey, archived.id)).toEqual(archived)
      } else {
        expect(await reopenWorkstreamRecord(db, ports, Date.now, input)).toMatchObject({
          ok: true,
          workstream: { status: 'active', members: archived.members }
        })
        expect(db.findWorkspaceHolder(workspaceId)).toBe(archived.id)
        const current = db.getWorkstream(input.projectKey, archived.id)
        if (!current) {
          throw new Error('Missing reopened workstream')
        }
        current.status = 'archived'
        db.updateWorkstreamCas(current, current.revision)
        const newer = await new WorkstreamLifecycle(db, {}).create({
          operationId: 'new',
          projectKey: input.projectKey,
          name: 'new holder',
          attachedWorkspaces: archived.members
        })
        if (newer.status !== 'created') {
          throw new Error(newer.reason)
        }
        expect(await reopenWorkstreamRecord(db, ports, Date.now, input)).toMatchObject({
          ok: false,
          code: 'workspace_claimed',
          reason: expect.stringContaining(newer.workstream.id)
        })
      }
      if (isFolder) {
        expect(inspect).toHaveBeenCalledTimes(2)
      } else {
        expect(inspect).not.toHaveBeenCalled()
      }
      if (state === 'catalog-failed') {
        expect(db.findWorkspaceHolder(workspaceId)).toBe(archived.id)
      } else {
        expect(db.findWorkspaceHolder(workspaceId)).not.toBe(archived.id)
      }
    } finally {
      db.close()
    }
  }
)
