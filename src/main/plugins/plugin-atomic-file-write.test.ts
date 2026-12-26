import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import { writePluginFileAtomically } from './plugin-atomic-file-write'

// A failed rename cannot be provoked on CI, so queue the errno codes instead.
const locks = vi.hoisted(() => ({ codes: [] as string[] }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    rename: async (source: string, target: string) => {
      const code = locks.codes.shift()
      if (!code) {
        return actual.rename(source, target)
      }
      throw Object.assign(new Error(`simulated ${code}`), { code })
    }
  }
})

describe('writePluginFileAtomically', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'quirky-plugin-atomic-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('writes contents and leaves no temp file behind', async () => {
    const target = join(dir, 'current')
    await writePluginFileAtomically(target, 'abc123')
    expect(await readFile(target, 'utf8')).toBe('abc123')
    expect(await readdir(dir)).toEqual(['current'])
  })

  it('replaces an existing file', async () => {
    const target = join(dir, 'plugins.lock.json')
    await writePluginFileAtomically(target, 'first')
    await writePluginFileAtomically(target, 'second')
    expect(await readFile(target, 'utf8')).toBe('second')
    expect(await readdir(dir)).toEqual(['plugins.lock.json'])
  })

  it('applies the requested mode', async () => {
    const target = join(dir, 'provenance.json')
    await writePluginFileAtomically(target, '{}', { mode: 0o600 })
    const mode = (await stat(target)).mode & 0o777

    expect(mode).toBe(0o600)
  })

  it('cleans up the temp file when the write fails', async () => {
    await expect(writePluginFileAtomically(join(dir, 'missing', 'x'), 'v')).rejects.toThrow()
    expect(await readdir(dir)).toEqual([])
  })

  it('cleans up the temp file when the rename fails', async () => {
    locks.codes = ['EPERM']
    await expect(writePluginFileAtomically(join(dir, 'current'), 'v')).rejects.toMatchObject({
      code: 'EPERM'
    })
    expect(await readdir(dir)).toEqual([])
  })

  it('denied staging preflight cleans the temp file and never lands', async () => {
    const target = join(dir, 'current')
    await writePluginFileAtomically(target, 'before')
    await expect(
      writePluginFileAtomically(target, 'after', {
        beforeRenameAsync: async () => {
          throw new Error('refused at staging')
        }
      })
    ).rejects.toThrow('refused at staging')
    expect(await readFile(target, 'utf8')).toBe('before')
    expect(await readdir(dir)).toEqual(['current'])
  })

  it('allowed staging preflight still lands through the synchronous guard', async () => {
    const target = join(dir, 'current')
    const order: string[] = []
    await writePluginFileAtomically(target, 'landed', {
      beforeRenameAsync: async () => {
        order.push('preflight')
      },
      beforeRename: () => {
        order.push('guard')
      }
    })
    expect(order).toEqual(['preflight', 'guard'])
    expect(await readFile(target, 'utf8')).toBe('landed')
    expect(await readdir(dir)).toEqual(['current'])
  })

  it('runs concurrent writers to one target without leaking temp files', async () => {
    const target = join(dir, 'sources.json')
    await Promise.all(
      Array.from({ length: 8 }, (_unused, index) =>
        writePluginFileAtomically(target, `value-${index}`)
      )
    )
    expect(await readdir(dir)).toEqual(['sources.json'])
    expect(await readFile(target, 'utf8')).toMatch(/^value-\d$/)
  })
})
