import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDiskBaselineSignature } from '../../../../shared/disk-baseline-signature'
import { writeLocalTextFileWithDiskPrecondition } from '../../../ipc/filesystem/local-disk-write-precondition'
import type { QuirkyRuntimeService } from '../../../runtime/quirky-runtime'
import { createUnsavedTextGateway } from './unsaved-text-gateway'

const MINUTE = 60_000
let root: string
let outside: string
let now: number

const gateway = createUnsavedTextGateway({
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: editor saves never reach the runtime.
  runtime: {} as QuirkyRuntimeService,
  workspaceRoot: (workspaceId) =>
    workspaceId === 'ws' ? root : workspaceId === 'inner' ? join(root, 'src') : null
})

/** What an editor does: a write guarded by the text it loaded. */
const editorSave = (path: string, content: string, loaded = 'old') =>
  writeLocalTextFileWithDiskPrecondition(path, content, {
    expectedSignature: getDiskBaselineSignature(loaded)
  })

const savesSince = (from: number) => gateway.editorSavesDuring('ws', from, Date.now())

beforeEach(async () => {
  // Each test's saves are older than an hour to the next, so none leak across.
  now = (now ?? Date.parse('2026-01-01T00:00:00Z')) + 24 * 60 * MINUTE
  vi.useFakeTimers({ toFake: ['Date'], now })
  root = await mkdtemp(join(tmpdir(), 'editor-saves-ws-'))
  outside = await mkdtemp(join(tmpdir(), 'editor-saves-out-'))
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src/a.ts'), 'old')
  await writeFile(join(root, 'src/b.ts'), 'old')
  await writeFile(join(outside, 'c.ts'), 'old')
})

afterEach(async () => {
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
})

describe('recent editor saves', () => {
  it('names the workspace files saved in the asked time, once each', async () => {
    await editorSave(join(root, 'src/a.ts'), 'one')
    vi.setSystemTime(now + 5 * MINUTE)
    await editorSave(join(root, 'src/b.ts'), 'two')
    await editorSave(join(root, 'src/b.ts'), 'three', 'two')
    await editorSave(join(outside, 'c.ts'), 'elsewhere')

    expect(savesSince(now + MINUTE)).toEqual([{ name: 'src/b.ts' }])
    expect(savesSince(now)).toEqual([{ name: 'src/a.ts' }, { name: 'src/b.ts' }])
    expect(gateway.editorSavesDuring('ws', now, now + MINUTE)).toEqual([{ name: 'src/a.ts' }])
    expect(gateway.editorSavesDuring('unknown', now, now + MINUTE)).toEqual([])
  })

  it('names a file saved through a link by where it really is', async () => {
    await symlink(join(root, 'src'), join(outside, 'alias'))

    await editorSave(join(outside, 'alias/a.ts'), 'one')

    expect(savesSince(now)).toEqual([{ name: 'src/a.ts' }])
  })

  it('names a save for every workspace whose folder holds the file', async () => {
    await editorSave(join(root, 'src/a.ts'), 'one')

    expect(savesSince(now)).toEqual([{ name: 'src/a.ts' }])
    expect(gateway.editorSavesDuring('inner', now, Date.now())).toEqual([{ name: 'a.ts' }])
  })

  it('leaves out writes that changed nothing or were not an editor’s guarded save', async () => {
    await editorSave(join(root, 'src/a.ts'), 'old')
    await editorSave(join(root, 'src/b.ts'), 'mine', 'a stale version')
    await writeLocalTextFileWithDiskPrecondition(join(root, 'src/a.ts'), 'agent', undefined)
    await writeFile(join(root, 'src/b.ts'), 'another program')

    expect(savesSince(now)).toEqual([])
  })

  it('reports a save that closely follows another to a time that holds only the second', async () => {
    await editorSave(join(root, 'src/a.ts'), 'one')
    vi.setSystemTime(now + 600)
    await editorSave(join(root, 'src/a.ts'), 'two', 'one')

    expect(gateway.editorSavesDuring('ws', now + 500, now + 700)).toEqual([{ name: 'src/a.ts' }])
    expect(savesSince(now + 1_000)).toEqual([])
    expect(gateway.editorSavesDuring('ws', now - MINUTE, now - 1)).toEqual([])
  })

  it('forgets a save after an hour', async () => {
    await editorSave(join(root, 'src/a.ts'), 'one')
    vi.setSystemTime(now + 61 * MINUTE)

    expect(savesSince(now)).toEqual([])
  })

  it('keeps only the most recently saved files', async () => {
    for (let index = 0; index <= 200; index += 1) {
      await writeFile(join(root, `f${index}`), 'old')
      await editorSave(join(root, `f${index}`), 'new')
    }

    const names = savesSince(now).map((save) => save.name)
    expect(names).toHaveLength(200)
    expect(names).not.toContain('f0')
    expect(names).toContain('f200')
  })
})
