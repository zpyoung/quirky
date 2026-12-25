import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { fileMentionText } from '../../../shared/file-mention-text'
import { fileNow, filesFoundAgain, filesNamedIn } from './approved-files'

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

it('reads a path with a space or a quote whole, as the composer writes it', async () => {
  const there = ['src/my retry.ts', 'src/say "hi".ts']
  for (const path of there) {
    await writeFile(join(workspace, path), 'retry\n')
  }
  const said = [...there, 'docs/my plan'].map(fileMentionText).join(' ')
  // The other way Quirky writes a path that has a double quote.
  expect(await named(`See ${said}, and @'src/other "x" file.ts'.`)).toEqual({
    files: there,
    missing: ['docs/my plan', 'src/other "x" file.ts']
  })
})

it('calls missing only what can’t be anything but a file', async () => {
  const text =
    'Update @types/node and @acme/ui.kit, then ask @acme/reviewers, @jane.doe and @@neon. ' +
    'Run `src/build --out=x.ts`, not `https://example.com/a.html` or `src/**/*.ts`. ' +
    'Fix `src/gone.ts:12`, (@README.md) and "@docs/plan.md".'
  const { files, missing } = await named(text)
  expect(files).toEqual([])
  expect(missing.toSorted()).toEqual(['README.md', 'src/gone.ts'])
})

it('finds a file again that wasn’t there, as it is now', async () => {
  await symlink(join(root, 'private.txt'), join(workspace, 'link.txt'))
  const attachment = join(root, 'private.txt')
  const missing = ['src/retry.ts', attachment, 'link.txt', 'docs/plan.md']
  const again = await filesFoundAgain(missing, workspace)
  expect(again.files.map(({ path }) => path)).toEqual(['src/retry.ts', attachment])
  expect(again.files[0]).toMatchObject(await fileNow(workspace, 'src/retry.ts'))
  // A link that leads out of the workspace is not the file the person named.
  expect(again.missing).toEqual(['link.txt', 'docs/plan.md'])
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
