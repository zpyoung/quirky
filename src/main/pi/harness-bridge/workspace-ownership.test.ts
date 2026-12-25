import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readContainedSource } from '../../plugins/contained-source-file'
import { ownersOf } from './workspace-ownership'

vi.mock(import('../../plugins/contained-source-file'), async (importOriginal) => {
  const original = await importOriginal()
  return { ...original, readContainedSource: vi.fn(original.readContainedSource) }
})

const OWNER = 'export const open = () => 1\n'
const { signal } = new AbortController()
let root: string

const map = (path = 'src/store.ts') => ({
  version: 1,
  id: 'owners',
  revision: 1,
  sourceRevision: 'a'.repeat(40),
  scope: { project: 'notes', member: { key: 'notes', host: 'local' } },
  mechanisms: [
    {
      id: 'notes.store',
      domain: 'notes',
      revision: 1,
      behavior: 'Keep notes in one place',
      aliases: [],
      authority: {
        modules: [
          { path, declares: ['open'], digest: createHash('sha256').update(OWNER).digest('hex') }
        ],
        provider: null
      },
      readers: [],
      constraints: [],
      reviewRule: { id: 'rule:store', text: 'The reviewer looks for a second store.' },
      exceptions: []
    }
  ]
})
const writeMap = (content: string) => writeFile(join(root, 'config/ownership-map.json'), content)

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'ownership-')))
  await mkdir(join(root, 'src'))
  await mkdir(join(root, 'config'))
  await writeFile(join(root, 'src/store.ts'), OWNER)
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('has no owner to name in a folder without a map, or for a file the map leaves out', async () => {
  await expect(ownersOf(root, ['src/store.ts'], signal)).resolves.toEqual({ status: 'none' })
  await writeMap(JSON.stringify(map()))
  await expect(ownersOf(root, ['src/other.ts'], signal)).resolves.toEqual({ status: 'none' })
})

it('names the rule of the mechanism a file belongs to, and says when the map is older', async () => {
  await writeMap(JSON.stringify(map()))
  const mechanism = {
    id: 'notes.store',
    domain: 'notes',
    rule: 'The reviewer looks for a second store.'
  }
  await expect(ownersOf(root, ['src/store.ts'], signal)).resolves.toEqual({
    status: 'known',
    mechanisms: [{ ...mechanism, stale: false }]
  })
  await writeFile(join(root, 'src/store.ts'), 'export const open = () => 2\n')
  await expect(ownersOf(root, ['src/store.ts'], signal)).resolves.toEqual({
    status: 'known',
    mechanisms: [{ ...mechanism, stale: true }]
  })
})

it.each(['not json', '{}', JSON.stringify({ ...map(), mechanisms: 'none' })])(
  'says that a map such as %j can’t be read',
  async (content) => {
    await writeMap(content)
    await expect(ownersOf(root, ['src/store.ts'], signal)).resolves.toEqual({
      status: 'unreadable'
    })
  }
)

it('reads no file outside the workspace that a map names', async () => {
  vi.mocked(readContainedSource).mockClear()
  await writeMap(JSON.stringify(map('../outside.ts')))
  await expect(ownersOf(root, ['src/store.ts'], signal)).resolves.toEqual({ status: 'unreadable' })
  expect(vi.mocked(readContainedSource).mock.calls.map(([, path]) => path)).toEqual([
    'config/ownership-map.json'
  ])
})
