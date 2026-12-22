import { expect, it, vi } from 'vitest'
import { GIT_CHECK_IGNORED_MAX_PATHS } from '../../../shared/git-check-ignored-limit'
import { localRuntimeApi } from './local-runtime-call.test-fixture'
import { getRuntimeGitIgnoredPaths } from './runtime-git-status-client'

it('asks about a long path list in parts the server accepts and joins the answers', async () => {
  const sizes: number[] = []
  vi.stubGlobal('window', {
    api: {
      runtime: localRuntimeApi({
        'git.checkIgnored': (params: { paths: string[] }) => {
          sizes.push(params.paths.length)
          return params.paths.slice(-1)
        }
      })
    }
  })
  const paths = Array.from(
    { length: GIT_CHECK_IGNORED_MAX_PATHS * 2 + 1 },
    (_, index) => `file-${index}`
  )

  const ignored = await getRuntimeGitIgnoredPaths(
    { target: { kind: 'local' }, worktreeId: 'wt-1', worktreePath: '/repo' },
    paths
  )

  expect(sizes).toEqual([GIT_CHECK_IGNORED_MAX_PATHS, GIT_CHECK_IGNORED_MAX_PATHS, 1])
  expect(ignored).toEqual(['file-1999', 'file-3999', 'file-4000'])
})
