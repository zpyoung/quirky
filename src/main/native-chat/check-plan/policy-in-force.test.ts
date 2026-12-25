import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { checksCovering } from './policy-in-force'

const POLICY = `checks:
  - id: store-tests
    title: Store tests
    kind: tests
    paths: ['src/store/**']
    run: pnpm test {files}
  - id: phone-ui
    title: Phone UI
    kind: ui
    paths: ['mobile/**']
    ci: ['ui']
`
let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'policy-in-force-'))
})
afterEach(() => rm(directory, { recursive: true, force: true }))

it('names the checks whose paths cover one of the files, and none without a list', async () => {
  const covering = async (...paths: string[]) =>
    (await checksCovering(directory, null, paths)).map(({ id }) => id)
  expect(await covering('src/store/save.ts')).toEqual([])
  await writeFile(join(directory, 'quirky.yaml'), POLICY)
  expect(await covering('src/store/save.ts', 'README.md')).toEqual(['store-tests'])
  expect(await covering('src/store/save.ts', 'mobile/app.ts')).toEqual(['store-tests', 'phone-ui'])
  expect(await covering('src/other.ts')).toEqual([])
})

it('counts paths from the folder the chat runs in, inside a larger workspace', async () => {
  const folder = join(directory, 'packages/app')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'quirky.yaml'), POLICY)
  const workspace = await realpath(directory)
  const covering = async (path: string) =>
    (await checksCovering(folder, null, [join(workspace, path)])).map(({ id }) => id)
  expect(await covering('packages/app/src/store/save.ts')).toEqual(['store-tests'])
  expect(await covering('src/store/save.ts')).toEqual([])
})
