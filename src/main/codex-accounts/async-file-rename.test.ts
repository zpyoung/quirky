import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { writeFileDurable } from '../durable-file-write'

const rename = vi.hoisted(() => vi.fn())
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  rename.mockImplementation(actual.rename)
  return { ...actual, rename }
})

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
  rename.mockClear()
  vi.restoreAllMocks()
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'quirky-async-rename-'))
  roots.push(root)
  const target = join(root, 'state.json')
  const temporary = join(root, 'temporary.json')
  writeFileSync(target, 'old')
  return { root, target, temporary }
}

it.each(['EBUSY', 'ENOSPC'])(
  'preserves the old file when the rename fails with %s',
  async (code) => {
    const { root, target, temporary } = fixture()
    rename.mockRejectedValueOnce(Object.assign(new Error('injected file failure'), { code }))
    await expect(writeFileDurable(temporary, target, 'new')).rejects.toThrow(
      'injected file failure'
    )
    expect(rename).toHaveBeenCalledTimes(1)
    expect(readFileSync(target, 'utf8')).toBe('old')
    expect(readdirSync(root)).toEqual(['state.json'])
  }
)
