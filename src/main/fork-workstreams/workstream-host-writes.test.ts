import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { copyFileIntoWorkspace } from './workstream-attach-file'
import { createPeerAttachDestination, type HostWriteRuntime } from './workstream-host-writes'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const WORKSPACE = { selector: 'id:api::/srv/api', folderWorkspaceId: null }

type PeerCall = { method: string; params: unknown }

const chunkParams = z.object({ contentBase64: z.string(), append: z.boolean() })

function peerRuntime(handle: (call: PeerCall) => unknown = () => ({ ok: true })): {
  runtime: HostWriteRuntime
  calls: PeerCall[]
} {
  const calls: PeerCall[] = []
  const runtime: HostWriteRuntime = {
    resolveOrchestrationWorkerServer: (selector) => ({
      environmentId: selector,
      pairingRevision: 2
    }),
    callOrchestrationWorkerServer: (_environmentId, method, params) => {
      const call = { method, params }
      calls.push(call)
      return Promise.resolve(handle(call))
    }
  }
  return { runtime, calls }
}

function showsWorktree(call: PeerCall): unknown {
  return call.method === 'worktree.show' ? { worktree: { path: '/srv/api' } } : { ok: true }
}

describe('peer attach destination', () => {
  it('resolves the workspace root on the peer and writes the copy through its file methods', async () => {
    const { runtime, calls } = peerRuntime(showsWorktree)
    const destination = await createPeerAttachDestination(runtime, 'env-1', WORKSPACE)

    await destination.writeFileBase64('/srv/api/.quirky/workstream/rates.csv', 'ZXUsMC4yCg==')

    expect(destination.workspaceRoot).toBe('/srv/api')
    expect(calls.map((call) => call.method)).toEqual([
      'worktree.show',
      'files.delete',
      'files.writeBase64Chunk'
    ])
    expect(calls[2].params).toEqual({
      worktree: 'id:api::/srv/api',
      relativePath: '.quirky/workstream/rates.csv',
      contentBase64: 'ZXUsMC4yCg==',
      append: false
    })
  })

  it('reads a folder workspace root from the peer catalog', async () => {
    const { runtime } = peerRuntime((call) =>
      call.method === 'folderWorkspace.list'
        ? { folderWorkspaces: [{ id: 'docs', folderPath: '/srv/docs' }] }
        : { ok: true }
    )

    const destination = await createPeerAttachDestination(runtime, 'env-1', {
      selector: 'id:folder:docs',
      folderWorkspaceId: 'docs'
    })

    expect(destination.workspaceRoot).toBe('/srv/docs')
  })

  it('sends a large copy as appended chunks that are each valid base64', async () => {
    const { runtime, calls } = peerRuntime(showsWorktree)
    const destination = await createPeerAttachDestination(runtime, 'env-1', WORKSPACE)
    const content = Buffer.alloc(2.5 * 1024 * 1024, 7).toString('base64')

    await destination.writeFileBase64('/srv/api/.quirky/workstream/big.bin', content)

    const chunks = calls
      .filter((call) => call.method === 'files.writeBase64Chunk')
      .map((call) => chunkParams.parse(call.params))
    expect(chunks.map((chunk) => chunk.append)).toEqual([false, true, true, true])
    expect(chunks.map((chunk) => chunk.contentBase64).join('')).toBe(content)
    expect(chunks.slice(0, -1).every((chunk) => chunk.contentBase64.length % 4 === 0)).toBe(true)
  })

  it('reports an unreachable host as unavailable, whether the root read or the write fails', async () => {
    const offline = peerRuntime(() => {
      throw new Error('peer offline')
    })
    await expect(
      createPeerAttachDestination(offline.runtime, 'env-1', WORKSPACE)
    ).rejects.toMatchObject({
      code: 'unavailable',
      reason: 'host_unreachable'
    })

    const dropsOnWrite = peerRuntime((call) => {
      if (call.method === 'files.writeBase64Chunk') {
        throw new Error('connection reset')
      }
      return showsWorktree(call)
    })
    const destination = await createPeerAttachDestination(dropsOnWrite.runtime, 'env-1', WORKSPACE)
    await expect(
      destination.writeFileBase64('/srv/api/.quirky/workstream/a.txt', 'YQ==')
    ).rejects.toMatchObject({ code: 'unavailable', reason: 'host_unreachable' })
  })

  it('refuses a file over the size limit before anything reaches the peer', async () => {
    const root = mkdtempSync(join(tmpdir(), 'workstream-peer-attach-'))
    try {
      writeFileSync(join(root, 'big.bin'), Buffer.alloc(10 * 1024 * 1024 + 1))
      const { runtime, calls } = peerRuntime(showsWorktree)
      const destination = await createPeerAttachDestination(runtime, 'env-1', WORKSPACE)

      await expect(
        copyFileIntoWorkspace({ folderPath: root, path: 'big.bin', destination })
      ).rejects.toMatchObject({ reason: 'attachment_too_large' })
      expect(calls.map((call) => call.method)).toEqual(['worktree.show'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
