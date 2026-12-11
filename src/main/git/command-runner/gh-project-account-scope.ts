import { AsyncLocalStorage } from 'node:async_hooks'
import { resolve } from 'node:path'
import type { GhAccountBinding } from '../../../shared/github/account-binding'

const requests = new AsyncLocalStorage<{ repoPath: string; account?: GhAccountBinding }>()

export function withGhProjectAccount<T>(
  repoPath: string,
  account: GhAccountBinding | undefined,
  request: () => T
): T {
  return account || requests.getStore()
    ? requests.run({ repoPath: resolve(repoPath), account }, request)
    : request()
}

export function resolveGhProjectAccount<T extends { cwd?: string; ghAccount?: GhAccountBinding }>(
  options: T
): T {
  const scope = requests.getStore()
  if (
    options.ghAccount ||
    !scope?.account ||
    (options.cwd && resolve(options.cwd) !== scope.repoPath)
  ) {
    return options
  }
  return { ...options, ghAccount: scope.account }
}
