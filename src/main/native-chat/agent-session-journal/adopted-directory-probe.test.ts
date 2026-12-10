import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { assertAdoptedSourceIdentity } from './adopted-transcript-source'

let root: string | undefined

afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
})

it('adopts a conversation recorded under the real path of a symlinked workspace', async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-adopted-dir-')))
  const real = join(root, 'real', 'app')
  const linked = join(root, 'linked')
  await mkdir(real, { recursive: true })
  await symlink(join(root, 'real'), linked)
  const source = { providerSessionId: 'session-1', workspaceCwd: join(linked, 'app') }

  await expect(
    assertAdoptedSourceIdentity(source, { sessionId: 'session-1', cwd: real })
  ).resolves.toBeUndefined()
  await expect(
    assertAdoptedSourceIdentity(source, { sessionId: 'session-1', cwd: join(root, 'elsewhere') })
  ).rejects.toThrow('belongs to another directory')
})

it('pins a nested directory under the selected workspace spelling and refuses an escaping symlink', async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-adopted-dir-')))
  const workspace = join(root, 'workspace')
  const nested = join(workspace, 'nested')
  const alias = join(root, 'alias')
  const outside = join(root, 'workspace-sibling')
  await mkdir(nested, { recursive: true })
  await mkdir(outside)
  await symlink(workspace, alias)
  await symlink(outside, join(workspace, 'escape'))
  const source = {
    providerSessionId: 'adopted',
    workspaceCwd: alias,
    allowSubfolder: true as const
  }

  await expect(
    assertAdoptedSourceIdentity(source, { sessionId: 'adopted', cwd: nested })
  ).resolves.toBe(join(alias, 'nested'))
  for (const cwd of [outside, join(alias, 'escape')]) {
    await expect(
      assertAdoptedSourceIdentity(source, { sessionId: 'adopted', cwd })
    ).rejects.toThrow('belongs to another directory')
  }
})
