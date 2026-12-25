import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  enoent,
  renameMock,
  resolveAuthorizedPathMock,
  statMock
} from './quirky-runtime-files-mock-registry'
import {
  createRuntimeFileCommands,
  useRuntimeFileCommandsLifecycle
} from './quirky-runtime-files-test-harness'
import {
  absoluteFileTarget,
  resolveTerminalArtifactPath,
  useTerminalArtifactTempFiles
} from './quirky-runtime-files-terminal-artifact-fixtures'
import type { QuirkyRuntimeService } from './quirky-runtime'
import { eraseRpcMethods } from './rpc/core'
import { FILE_TERMINAL_ARTIFACT_METHODS } from './rpc/methods/files-terminal-artifact-methods'

vi.mock('fs', async () => (await import('./quirky-runtime-files-mock-registry')).fsModuleMock())
vi.mock('fs/promises', async () =>
  (await import('./quirky-runtime-files-mock-registry')).fsPromisesModuleMock()
)
vi.mock(
  './file-watcher-host',
  async () => (await import('./quirky-runtime-files-mock-registry')).fileWatcherHostMock
)
vi.mock('../ipc/filesystem-auth', async () =>
  (await import('./quirky-runtime-files-mock-registry')).filesystemAuthModuleMock()
)
vi.mock('../git/runner', async () =>
  (await import('./quirky-runtime-files-mock-registry')).gitRunnerModuleMock()
)
vi.mock(
  '../ipc/local-worktree-runtime-options',
  async () => (await import('./quirky-runtime-files-mock-registry')).localWorktreeRuntimeOptionsMock
)

describe('RuntimeFileCommands', () => {
  useRuntimeFileCommandsLifecycle()

  describe('resolveTerminalPath', () => {
    const { tempDirs, tempFile } = useTerminalArtifactTempFiles()

    it('returns an absolute open target for an existing local temp path outside the worktree', async () => {
      const artifactPath = await tempFile('result.json', '{}')
      const { commands } = createRuntimeFileCommands({ path: '/repo' })
      resolveAuthorizedPathMock.mockImplementation(async (p: string) => p)
      statMock.mockResolvedValue({ isDirectory: () => false, size: 12, dev: 1, ino: 2, mtimeMs: 3 })
      const canonicalPath = await realpath(artifactPath)

      const result = await resolveTerminalArtifactPath(commands, artifactPath)

      expect(result).toMatchObject({
        worktree: 'wt-1',
        relativePath: null,
        absolutePath: canonicalPath,
        exists: true,
        isDirectory: false,
        openTarget: {
          kind: 'absolute-file',
          provider: 'local',
          absolutePath: canonicalPath
        }
      })
      expect(result.openTarget?.kind === 'absolute-file' ? result.openTarget.grantId : '').toMatch(
        /\S/
      )
      expect(resolveAuthorizedPathMock).not.toHaveBeenCalledWith(canonicalPath, expect.anything())
      expect(statMock).not.toHaveBeenCalled()
    })

    // Why: a chat link or typed path carries no terminal; the caller's terminal access is the authority.
    it('grants a writable file outside every workspace with no terminal or chat context', async () => {
      const artifactPath = await tempFile('handoff.md', '# handoff')
      const { commands } = createRuntimeFileCommands({ path: '/repo' })

      const result = await commands.resolveTerminalPath(
        'id:wt-1',
        artifactPath,
        null,
        'client-a',
        null,
        true
      )

      expect(result).toMatchObject({
        relativePath: null,
        absolutePath: await realpath(artifactPath),
        exists: true,
        isDirectory: false,
        openTarget: { kind: 'absolute-file', provider: 'local' }
      })
      const target = absoluteFileTarget(result)
      await expect(
        commands.readTerminalArtifactFile(
          'id:wt-1',
          target.grantId,
          target.absolutePath,
          'client-a'
        )
      ).resolves.toMatchObject({ content: '# handoff' })
      // Why: chat-cited grants used to be read-only; the caller may already write this file.
      await expect(
        commands.writeTerminalArtifactFile(
          'id:wt-1',
          target.grantId,
          target.absolutePath,
          '# changed',
          'client-a'
        )
      ).resolves.toEqual({ ok: true })
    })

    it('refuses a phone save over non-UTF-8 text but lets a desktop convert it', async () => {
      const latin1 = Buffer.from('caf\xe9,1\n', 'latin1')
      const artifactPath = await tempFile('menu.csv', '')
      await writeFile(artifactPath, latin1)
      const { rename } = await vi.importActual<typeof FsPromises>('fs/promises')
      renameMock.mockImplementation(rename)
      resolveAuthorizedPathMock.mockImplementation(async (p: string) => p)
      const { commands } = createRuntimeFileCommands({ path: '/repo' })
      const target = absoluteFileTarget(await resolveTerminalArtifactPath(commands, artifactPath))
      const write = eraseRpcMethods(FILE_TERMINAL_ARTIFACT_METHODS).find(
        ({ name }) => name === 'files.writeTerminalArtifact'
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this handler calls only the runtime's file commands.
      const runtime = commands as unknown as QuirkyRuntimeService
      const saveFrom = async (clientKind: 'mobile' | 'runtime', content: string) =>
        write?.handler(
          { worktree: 'id:wt-1', ...target, content },
          { runtime, clientId: 'client-a', clientKind }
        )

      await expect(saveFrom('mobile', 'caf\uFFFD,2\n')).rejects.toThrow('binary_file')
      await expect(readFile(artifactPath)).resolves.toEqual(latin1)

      await expect(saveFrom('runtime', 'café,2\n')).resolves.toEqual({ ok: true })
      await expect(readFile(artifactPath, 'utf8')).resolves.toBe('café,2\n')
    })

    it('reports a missing file outside every workspace as absent', async () => {
      const { commands } = createRuntimeFileCommands({ path: '/repo' })
      const missingPath = join(tmpdir(), `quirky-missing-${process.pid}-${Date.now()}.md`)

      const result = await commands.resolveTerminalPath('id:wt-1', missingPath, null, 'client-a')

      expect(result).toMatchObject({ relativePath: null, exists: false })
      expect(result.openTarget).toBeUndefined()
    })

    // Why: procfs reports size 0 for files with content, so the grant digest cannot trust stat size.
    it.runIf(process.platform === 'linux')('reads a procfs file that reports size 0', async () => {
      const { commands } = createRuntimeFileCommands({ path: '/repo' })

      const target = absoluteFileTarget(
        await commands.resolveTerminalPath('id:wt-1', '/proc/version', null, 'client-a')
      )

      await expect(
        commands.readTerminalArtifactFile(
          'id:wt-1',
          target.grantId,
          target.absolutePath,
          'client-a'
        )
      ).resolves.toMatchObject({ content: expect.stringContaining('Linux') })
    })

    // Why: opening a FIFO or device blocking would stall a host threadpool thread.
    it.skipIf(false)('refuses a device instead of granting it', async () => {
      const { commands } = createRuntimeFileCommands({ path: '/repo' })

      await expect(
        commands.resolveTerminalPath('id:wt-1', '/dev/null', null, 'client-a')
      ).rejects.toThrow('Not a regular file')
    })

    it('resolves a relative path against the terminal cwd, not a stale client cwd', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'quirky-terminal-artifact-'))
      tempDirs.push(dir)
      await writeFile(join(dir, 'result.json'), '{}')
      const { commands } = createRuntimeFileCommands({ path: '/repo' })
      resolveAuthorizedPathMock.mockImplementation(async (p: string) => p)
      statMock.mockRejectedValue(enoent())

      const result = await resolveTerminalArtifactPath(commands, 'result.json', dir)

      expect(result).toMatchObject({
        relativePath: 'result.json',
        absolutePath: '/repo/result.json',
        exists: false
      })
      expect(result.openTarget).toBeUndefined()
    })

    it('uses the canonical local temp artifact path for the exact grant', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'quirky-terminal-artifact-'))
      tempDirs.push(dir)
      const artifactPath = join(dir, 'result.json')
      const linkPath = join(dir, 'link-result.json')
      await writeFile(artifactPath, '{}')
      await symlink(artifactPath, linkPath)
      const { commands } = createRuntimeFileCommands({ path: '/repo' })
      resolveAuthorizedPathMock.mockImplementation(async (p: string) => p)
      statMock.mockResolvedValue({ isDirectory: () => false, size: 2, dev: 1, ino: 2, mtimeMs: 3 })
      const canonicalPath = await realpath(artifactPath)

      const result = await resolveTerminalArtifactPath(commands, linkPath)

      expect(result).toMatchObject({
        relativePath: null,
        absolutePath: canonicalPath,
        exists: true,
        openTarget: {
          kind: 'absolute-file',
          provider: 'local',
          absolutePath: canonicalPath
        }
      })
      expect(resolveAuthorizedPathMock).not.toHaveBeenCalledWith(canonicalPath, expect.anything())
      expect(resolveAuthorizedPathMock).not.toHaveBeenCalledWith(linkPath, expect.anything())
    })

    it('does not stat this machine for a path outside an SSH workspace', async () => {
      const { commands, store } = createRuntimeFileCommands({ path: '/repo' })
      store.getRepo.mockReturnValue({ connectionId: 'ssh-1' })

      await expect(
        commands.resolveTerminalPath('id:wt-1', '/tmp/link-result.json', null, 'client-a')
      ).rejects.toThrow('outside an SSH workspace')
      expect(statMock).not.toHaveBeenCalled()
    })
  })
})
