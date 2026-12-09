import { expect, it, vi } from 'vitest'
import { closeMR } from './merge-request-state-mutations'
import { glabExecFileAsync } from '../git/runner'
import type * as Runner from '../git/runner'

vi.mock('../git/runner', async (original) => ({
  ...(await original<typeof Runner>()),
  glabExecFileAsync: vi.fn(async () => ({ stdout: '', stderr: '' }))
}))

it('targets the project host for local repositories, not glab default host', async () => {
  await closeMR('/repo', 7, undefined, null, { host: 'gitlab.example.internal', path: 'grp/app' })

  const [args, options] = vi.mocked(glabExecFileAsync).mock.calls[0] ?? []
  expect(args).toEqual(['mr', 'close', '7', '-R', 'grp/app'])
  expect(options).toMatchObject({ cwd: '/repo', env: { GITLAB_HOST: 'gitlab.example.internal' } })
})
