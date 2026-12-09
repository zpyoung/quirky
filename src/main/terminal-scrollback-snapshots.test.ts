import type * as FsPromises from 'node:fs/promises'
import { mkdtemp, open, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { TERMINAL_SCROLLBACK_REPLAY_BYTE_LIMIT } from '../shared/terminal-scrollback-limits'
import { readTerminalScrollbackSnapshot } from './terminal-scrollback-snapshots'

vi.mock('node:fs/promises', { spy: true })

it('returns only the bytes read when a snapshot shrinks between stat and replay', async () => {
  const snapshotRoot = await mkdtemp(join(tmpdir(), 'quirky-scrollback-'))
  const ref = `v1-${'a'.repeat(32)}`
  const path = join(snapshotRoot, `${ref}.bin`)
  const prefix = 'stale-prefix-'
  const tail = 'saved frame 👩‍💻\n'
  const padding = 'x'.repeat(TERMINAL_SCROLLBACK_REPLAY_BYTE_LIMIT - Buffer.byteLength(tail))
  try {
    await writeFile(path, prefix + tail + padding)
    const fs = await vi.importActual<typeof FsPromises>('node:fs/promises')
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const handle = await fs.open(...args)
      const stats = await handle.stat()
      vi.spyOn(handle, 'stat').mockImplementationOnce(async () => {
        await truncate(path, Buffer.byteLength(prefix + tail))
        return stats
      })
      return handle
    })

    await expect(readTerminalScrollbackSnapshot(ref, { snapshotRoot })).resolves.toBe(tail)
  } finally {
    await rm(snapshotRoot, { recursive: true, force: true })
  }
})

it('continues a short read when more bytes remain', async () => {
  const snapshotRoot = await mkdtemp(join(tmpdir(), 'quirky-scrollback-'))
  const ref = `v1-${'b'.repeat(32)}`
  const tail = '👩‍💻 across a short read\n'
  try {
    await writeFile(join(snapshotRoot, `${ref}.bin`), tail)
    const fs = await vi.importActual<typeof FsPromises>('node:fs/promises')
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const handle = await fs.open(...args)
      const positional: {
        read(
          buffer: Buffer,
          offset: number,
          length: number,
          position: number
        ): Promise<{ bytesRead: number; buffer: Buffer }>
      } = handle
      const read = positional.read.bind(handle)
      vi.spyOn(positional, 'read').mockImplementationOnce((buffer, offset, _length, position) =>
        read(buffer, offset, 2, position)
      )
      return handle
    })

    await expect(readTerminalScrollbackSnapshot(ref, { snapshotRoot })).resolves.toBe(tail)
  } finally {
    await rm(snapshotRoot, { recursive: true, force: true })
  }
})

it('reports an unreadable primary instead of painting stale legacy history', async () => {
  const ref = `v1-${'c'.repeat(32)}`
  const fallbackSnapshotRoot = await mkdtemp(join(tmpdir(), 'quirky-scrollback-'))
  try {
    await writeFile(join(fallbackSnapshotRoot, `${ref}.bin`), 'old legacy bytes')
    vi.mocked(open).mockRejectedValueOnce(
      Object.assign(new Error('Permission denied'), { code: 'EACCES' })
    )
    await expect(
      readTerminalScrollbackSnapshot(ref, {
        snapshotRoot: join(fallbackSnapshotRoot, 'profile'),
        fallbackSnapshotRoot
      })
    ).resolves.toEqual({ kind: 'read-failed' })
  } finally {
    await rm(fallbackSnapshotRoot, { recursive: true, force: true })
  }
})
