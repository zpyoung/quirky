import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { TERMINAL_PATH_IN_PLACE_MAX_BYTES } from '../../shared/runtime-file-contracts'
import { absoluteFileTarget } from './quirky-runtime-files-terminal-artifact-fixtures'
import { createRuntimeFileCommands } from './quirky-runtime-files-test-harness'

it('grants only the named sibling text file to the clicked workspace and its caller', async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'quirky-scoped-link-')))
  try {
    const clicked = { id: 'wt-clicked', path: join(scratch, 'clicked') }
    const sibling = { id: 'wt-sibling', path: join(scratch, 'sibling') }
    await Promise.all([mkdir(clicked.path), mkdir(sibling.path)])
    const target = join(sibling.path, 'note.txt')
    const overLimit = join(sibling.path, 'large.txt')
    const notText = join(sibling.path, 'image.png')
    const text = 'owner-approved terminal link fixture\n'
    await Promise.all([
      writeFile(target, text),
      writeFile(overLimit, 'a'.repeat(TERMINAL_PATH_IN_PLACE_MAX_BYTES + 1)),
      writeFile(notText, 'never preview this file')
    ])
    const { commands } = createRuntimeFileCommands({
      resolveRuntimeFileTarget: vi.fn(async (selector: string) => ({
        worktree: selector === 'id:wt-clicked' ? clicked : sibling,
        executionHostId: 'local'
      })),
      resolveKnownWorkspaceFileTarget: vi.fn(async (absolutePath: string) => ({
        worktree: sibling,
        relativePath: absolutePath.slice(sibling.path.length + 1),
        executionHostId: 'local'
      }))
    })
    const resolve = (pathText: string, owner = sibling.id) =>
      commands.resolveTerminalPath(
        'id:wt-clicked',
        pathText,
        null,
        'client-a',
        null,
        false,
        null,
        owner
      )

    const result = await resolve(target)
    const grant = absoluteFileTarget(result)
    expect(result).toMatchObject({
      worktree: clicked.id,
      openTarget: { absolutePath: target, byteLength: Buffer.byteLength(text), binary: false }
    })
    await expect(
      commands.readTerminalArtifactFile('id:wt-clicked', grant.grantId, target, 'client-a')
    ).resolves.toMatchObject({ worktree: clicked.id, content: text })
    await expect(
      commands.readTerminalArtifactFile('id:wt-sibling', grant.grantId, target, 'client-a')
    ).rejects.toThrow('terminal_file_grant_mismatch')
    await expect(
      commands.readTerminalArtifactFile('id:wt-clicked', grant.grantId, target, 'client-b')
    ).rejects.toThrow('terminal_file_grant_mismatch')
    await expect(resolve(target, clicked.id)).resolves.toMatchObject({ exists: false })
    await expect(resolve(overLimit)).resolves.toMatchObject({ openTarget: { kind: 'unsupported' } })
    await expect(resolve(notText)).resolves.toMatchObject({ openTarget: { kind: 'unsupported' } })
    commands.revokeTerminalFileGrantsForClient('client-a')
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
