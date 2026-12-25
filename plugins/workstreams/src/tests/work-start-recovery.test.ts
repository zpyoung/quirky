import type { Context } from '@quirky/plugin-sdk'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { WorkstreamCoordination } from '../domain/workstream-coordination'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import {
  WorkstreamsWorkStartProvider,
  type PendingWorkStarts
} from '../providers/work-start-provider'
import { WorkstreamsDb } from '../store/workstreams-db'

const projectKey = 'project:p1'
const input = {
  operationId: 'issue-start',
  workspace: 'worktree:wt-1',
  brief: 'Fix login redirect loop',
  tracker: { namespace: 'quirky.issues', projectKey, uid: 'uid-1', id: 'QRK-42', revision: 1 },
  approval: { subject: 'desktop', digest: '1'.repeat(64), expiresAt: 200 }
}

describe('Workstreams issue start recovery', () => {
  it('records a refusal on expired replay after a failed creation', async () => {
    const db = new WorkstreamsDb(':memory:')
    let now = 100
    const lifecycle = new WorkstreamLifecycle(db, {})
    const create = vi.spyOn(lifecycle, 'create').mockRejectedValueOnce(new Error('host rejected'))
    const work = new WorkstreamsWorkStartProvider(
      db,
      lifecycle,
      new WorkstreamCoordination(db, {}),
      () => now
    )
    try {
      await expect(work.workCreate(projectKey, input)).rejects.toThrow('host rejected')
      const lookup = { operationId: input.operationId }
      expect(work.operationsGet(projectKey, lookup)).toEqual({ status: 'missing', ...lookup })
      now = input.approval.expiresAt
      const refused = { status: 'refused', ...lookup }
      expect(await work.workCreate(projectKey, input)).toEqual(refused)
      expect(work.operationsGet(projectKey, lookup)).toEqual(refused)
      expect(await work.workCreate(projectKey, input)).toEqual(refused)
      expect(create).toHaveBeenCalledTimes(1)
      expect(db.listWorkstreams(projectKey)).toEqual([])
    } finally {
      create.mockRestore()
      db.close()
    }
  })

  it('keeps an expired replay pending until the original creation settles across invocations', async () => {
    const db = new WorkstreamsDb(':memory:')
    let now = 100
    const lifecycle = new WorkstreamLifecycle(db, {})
    const coordination = new WorkstreamCoordination(db, {})
    const pending: PendingWorkStarts = new Map()
    const work = new WorkstreamsWorkStartProvider(db, lifecycle, coordination, () => now, pending)
    const gate = Promise.withResolvers<void>()
    const create = lifecycle.create.bind(lifecycle)
    const creation = vi.spyOn(lifecycle, 'create').mockImplementation(async (request) => {
      await gate.promise
      return create(request)
    })
    const original = work.workCreate(projectKey, input)
    const recheck = new WorkstreamsWorkStartProvider(
      db,
      new WorkstreamLifecycle(db, {}),
      coordination,
      () => now,
      pending
    )
    now = input.approval.expiresAt
    const lookup = { operationId: input.operationId }
    const replay = recheck.workCreate(projectKey, input)
    try {
      expect(recheck.operationsGet(projectKey, lookup)).toEqual({ status: 'pending', ...lookup })
      expect(db.getReceipt(projectKey, `work.create:${input.operationId}`)).toBeNull()
      gate.resolve()
      const committed = await original
      expect(committed.status).toBe('committed')
      expect(await replay).toEqual(committed)
      expect(recheck.operationsGet(projectKey, lookup)).toEqual(committed)
      expect(await recheck.workCreate(projectKey, input)).toEqual(committed)
      expect(creation).toHaveBeenCalledTimes(1)
      expect(db.listWorkstreams(projectKey)).toHaveLength(1)
      expect(pending.size).toBe(0)
    } finally {
      gate.resolve()
      await Promise.allSettled([original, replay])
      creation.mockRestore()
      db.close()
    }
  })

  it.each([false, true])(
    'settles concurrent starts in independent workers with an expired replay: %s',
    async (expired) => {
      const directory = mkdtempSync(join(tmpdir(), 'work-start-recovery-'))
      const path = join(directory, 'workstreams.db')
      const db = new WorkstreamsDb(path)
      const replacementDb = new WorkstreamsDb(path)
      const entered = Promise.withResolvers<void>()
      const home =
        Promise.withResolvers<Awaited<ReturnType<Context['workspaces']['createFolder']>>>()
      const createFolder = vi.fn<Context['workspaces']['createFolder']>(() => {
        entered.resolve()
        return home.promise
      })
      const workspaces: Context['workspaces'] = {
        createFolder,
        deleteFolder: vi.fn(),
        createWorktree: vi.fn(),
        removeWorktree: vi.fn(),
        inspect: vi.fn(),
        readFile: vi.fn(),
        writeFile: vi.fn(),
        copyFile: vi.fn(),
        createBareWorktree: vi.fn(),
        discardPreview: vi.fn(),
        discardWorktree: vi.fn()
      }
      const work = new WorkstreamsWorkStartProvider(
        db,
        new WorkstreamLifecycle(db, { workspaces }),
        new WorkstreamCoordination(db, {}),
        () => 100
      )
      const replacement = new WorkstreamsWorkStartProvider(
        replacementDb,
        new WorkstreamLifecycle(replacementDb, { workspaces }),
        new WorkstreamCoordination(replacementDb, {}),
        () => (expired ? input.approval.expiresAt : 100)
      )
      const original = work.workCreate(projectKey, input)
      let replay: Promise<unknown> | undefined
      try {
        await entered.promise
        replay = replacement.workCreate(projectKey, input)
        if (expired) {
          expect(await replay).toEqual({ status: 'refused', operationId: input.operationId })
        }
        home.resolve({
          status: 'created',
          workspaceId: 'folder:recovered-home',
          hostId: 'local',
          path: join(directory, 'home'),
          createdFiles: []
        })
        const settled = await original
        expect(settled.status).toBe(expired ? 'refused' : 'committed')
        expect(await replay).toEqual(settled)
        const lookup = { operationId: input.operationId }
        expect(work.operationsGet(projectKey, lookup)).toEqual(settled)
        expect(replacement.operationsGet(projectKey, lookup)).toEqual(settled)
        expect(await replacement.workCreate(projectKey, input)).toEqual(settled)
        expect(createFolder).toHaveBeenCalledTimes(expired ? 1 : 2)
        expect(
          createFolder.mock.calls.every(([call]) => call.operationId === 'wc:issue-start:home')
        ).toBe(true)
        expect(db.listWorkstreams(projectKey)).toHaveLength(expired ? 0 : 1)
      } finally {
        home.resolve({ status: 'refused', code: 'test_cleanup', reason: 'Test ended' })
        await Promise.allSettled([original, replay])
        db.close()
        replacementDb.close()
        rmSync(directory, { recursive: true, force: true })
      }
    }
  )

  for (const failure of ['creation-reply', 'provider-receipt'] as const) {
    it.each(['lookup', 'replay'] as const)(
      `recovers saved creation after a lost ${failure}, even after approval expiry (%s)`,
      async (recovery) => {
        const db = new WorkstreamsDb(':memory:')
        let now = 100
        const lifecycle = new WorkstreamLifecycle(db, {})
        const coordination = new WorkstreamCoordination(db, {})
        const work = new WorkstreamsWorkStartProvider(db, lifecycle, coordination, () => now)
        const create = lifecycle.create.bind(lifecycle)
        const creation = vi.spyOn(lifecycle, 'create').mockImplementation(async (request) => {
          const result = await create(request)
          if (failure === 'creation-reply') {
            throw new Error('creation reply lost')
          }
          return result
        })
        const save = db.saveReceipt.bind(db)
        const receipt = vi.spyOn(db, 'saveReceipt').mockImplementation((...args) => {
          if (failure === 'provider-receipt' && args[2] === 'work.create') {
            throw new Error('provider receipt write failed')
          }
          return save(...args)
        })
        try {
          await expect(work.workCreate(projectKey, input)).rejects.toThrow(
            failure === 'creation-reply' ? 'creation reply lost' : 'provider receipt write failed'
          )
          expect(db.getReceipt(projectKey, `work.create:${input.operationId}`)).toBeNull()
          const saved = db.listWorkstreams(projectKey)
          expect(saved).toHaveLength(1)
          const expected = {
            status: 'committed',
            operationId: input.operationId,
            reference: `workstream:${saved[0]!.id}`
          }
          now = input.approval.expiresAt
          const restarted = new WorkstreamsWorkStartProvider(
            db,
            new WorkstreamLifecycle(db, {}),
            coordination,
            () => now
          )
          expect(
            recovery === 'lookup'
              ? restarted.operationsGet(projectKey, { operationId: input.operationId })
              : await restarted.workCreate(projectKey, input)
          ).toEqual(expected)
          expect(await restarted.workCreate(projectKey, input)).toEqual(expected)
          expect(restarted.operationsGet(projectKey, { operationId: input.operationId })).toEqual(
            expected
          )
          expect(db.listWorkstreams(projectKey)).toEqual(saved)
          expect(creation).toHaveBeenCalledTimes(1)
        } finally {
          receipt.mockRestore()
          creation.mockRestore()
          db.close()
        }
      }
    )
  }
})
