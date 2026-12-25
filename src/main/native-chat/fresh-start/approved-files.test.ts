import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { fileNow, filesNamedIn } from './approved-files'

let root: string
let workspace: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-approved-files-')))
  workspace = join(root, 'workspace')
  await mkdir(join(workspace, 'src'), { recursive: true })
  await writeFile(join(workspace, 'src/retry.ts'), 'retry\n')
  await writeFile(join(root, 'private.txt'), 'not for the agent\n')
})
afterEach(() => rm(root, { recursive: true, force: true }))

const named = async (text: string, attached: string[] = []) => {
  const { files, missing } = await filesNamedIn([text], attached, workspace)
  return { files: files.map(({ path }) => path), missing }
}

it('finds the files a message names, and a mentioned one that isn’t there', async () => {
  expect(
    await named(
      'See @src/retry.ts, `src/retry.ts:12` and @docs/plan.md. Run `pnpm test`, @someone.'
    )
  ).toEqual({ files: ['src/retry.ts'], missing: ['docs/plan.md'] })
})

it('reads nothing outside the workspace that only the text names', async () => {
  await symlink(join(root, 'private.txt'), join(workspace, 'link.txt'))
  expect(await named(`@../private.txt @link.txt \`${join(root, 'private.txt')}\``)).toEqual({
    files: [],
    missing: []
  })
})

it('keeps the person’s own attachment wherever it is', async () => {
  const attachment = join(root, 'private.txt')
  const gone = join(root, 'gone.png')
  expect(await named('', [attachment, gone])).toEqual({ files: [attachment], missing: [gone] })
})

it('tells an edit, a deletion and a folder in its place apart', async () => {
  const before = await fileNow(workspace, 'src/retry.ts')
  await writeFile(join(workspace, 'src/retry.ts'), 'edited\n')
  const after = await fileNow(workspace, 'src/retry.ts')
  expect(before).toHaveProperty('digest')
  expect(after).toHaveProperty('digest')
  expect(after).not.toEqual(before)
  await rm(join(workspace, 'src/retry.ts'))
  expect(await fileNow(workspace, 'src/retry.ts')).toEqual({ problem: 'missing' })
  await mkdir(join(workspace, 'src/retry.ts'))
  expect(await fileNow(workspace, 'src/retry.ts')).toEqual({ problem: 'not_a_file' })
})
