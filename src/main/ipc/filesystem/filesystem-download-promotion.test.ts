import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promoteDownloadedFileWithoutOverwrite } from './filesystem-download-promotion'

const faults = vi.hoisted(() => ({
  link: vi.fn<() => void>(),
  exclusiveHandle: vi.fn<(handle: FileHandle) => void>()
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    link: async (source: string, target: string) => {
      faults.link()
      await fs.link(source, target)
    },
    open: async (path: string, flags: string) => {
      const handle = await fs.open(path, flags)
      if (flags === 'wx') {
        faults.exclusiveHandle(handle)
      }
      return handle
    }
  }
})

let directory: string
let staged: string
let destination: string
beforeEach(async () => {
  faults.link.mockReset()
  faults.exclusiveHandle.mockReset()
  directory = await mkdtemp(join(tmpdir(), 'quirky-promotion-'))
  staged = join(directory, '.staged')
  destination = join(directory, 'report.pdf')
  await writeFile(staged, 'download bytes')
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function disableHardLinks(): void {
  faults.link.mockImplementation(() => {
    throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' })
  })
}

describe('download promotion', () => {
  it.each([false, true])(
    'claims a different name without overwriting a collision (copy fallback: %s)',
    async (fallback) => {
      if (fallback) {
        disableHardLinks()
      }
      await writeFile(destination, 'existing file')
      const next = join(directory, 'report (1).pdf')
      await expect(
        promoteDownloadedFileWithoutOverwrite(staged, destination, async () => next)
      ).resolves.toBe(next)
      await expect(readFile(destination, 'utf8')).resolves.toBe('existing file')
      await expect(readFile(next, 'utf8')).resolves.toBe('download bytes')
      await expect(readFile(staged)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  )

  it.each(['sync', 'close'] as const)(
    'propagates a fallback %s failure without touching the replacement at the claimed name',
    async (stage) => {
      disableHardLinks()
      const moved = join(directory, 'moved.pdf')
      faults.exclusiveHandle.mockImplementation((handle) => {
        const original = handle[stage].bind(handle)
        handle[stage] = async () => {
          await original()
          await rename(destination, moved)
          await writeFile(destination, 'another app saved this')
          throw new Error(`${stage} failed`)
        }
      })
      await expect(promoteDownloadedFileWithoutOverwrite(staged, destination)).rejects.toThrow(
        `Saving to ${destination} stopped partway (${stage} failed). An incomplete file may be left there.`
      )
      await expect(readFile(destination, 'utf8')).resolves.toBe('another app saved this')
      await expect(readFile(moved, 'utf8')).resolves.toBe('download bytes')
    }
  )
})
