import { expect, it } from 'vitest'
import { githubReadExecutionScope } from '../../github/github-read-execution-scope'
import { resolveGhProjectAccount, withGhProjectAccount } from './gh-project-account-scope'

it('keeps concurrent project requests on their own saved login and cache key', async () => {
  const first = { host: 'github.com', user: 'one' }
  const second = { host: 'github.com', user: 'two' }
  const query = (account: typeof first) =>
    withGhProjectAccount('/project', account, async () => {
      await Promise.resolve()
      return {
        options: resolveGhProjectAccount({ cwd: '/project' }),
        cacheKey: githubReadExecutionScope({ cwd: '/project' }, {})
      }
    })
  const [one, two] = await Promise.all([query(first), query(second)])
  expect(one.options).toEqual({ cwd: '/project', ghAccount: first })
  expect(two.options).toEqual({ cwd: '/project', ghAccount: second })
  expect(one.cacheKey).not.toBe(two.cacheKey)
  expect(resolveGhProjectAccount({ cwd: '/project' })).toEqual({ cwd: '/project' })
})

it('never supplies the current project account to another checkout', () => {
  const account = { host: 'github.com', user: 'one' }
  withGhProjectAccount('/project', account, () => {
    expect(resolveGhProjectAccount({ cwd: '/different' })).toEqual({ cwd: '/different' })
    expect(
      withGhProjectAccount('/different', undefined, () => resolveGhProjectAccount({}))
    ).toEqual({})
  })
})
