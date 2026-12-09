import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/vitest-host-ports-setup'
import type { RuntimeStore } from '../runtime-store-contract'
import { invalidateAuthorizedRootsCache } from '../../ipc/registered-worktree-roots-cache'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { RuntimeFileReads } from './file-reads'
import type { ResolvedRuntimeFileWorktree } from './file-target'

let base: string

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

it.skipIf(process.platform === 'win32')('rejects a FIFO without waiting for a writer', async () => {
  invalidateAuthorizedRootsCache()
  base = await realpath(await mkdtemp(join(tmpdir(), 'quirky-runtime-fifo-')))
  const root = join(base, 'project')
  await mkdir(root)
  installFakeAppEnvironment({ getPath: (name) => join(base, name) })
  execFileSync('mkfifo', [join(root, 'events.log')])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads only consult settings and registered repos.
  const store = {
    getSettings: () => ({}),
    getRepos: () => [
      { id: 'repo-1', path: root, displayName: 'repo', badgeColor: '#000', addedAt: 0 }
    ]
  } as unknown as RuntimeStore
  const reads = new RuntimeFileReads({
    requireStore: () => store,
    resolveRuntimeFileTarget: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads use only the worktree id and path.
      worktree: { id: 'wt', path: root } as ResolvedRuntimeFileWorktree,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  })

  await expect(reads.readMobileFile('id:wt', 'events.log')).rejects.toThrow('Not a regular file')
  await expect(reads.readFileExplorerPreview('id:wt', 'events.log')).rejects.toThrow(
    'Expected a regular file'
  )
})
