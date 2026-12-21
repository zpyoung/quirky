import { gitHubRepoParams } from '@/runtime/github-repo-rpc-params'
import type { GhAccountBinding } from '../../../../shared/github/account-binding'
import type { Repo } from '../../../../shared/repo-types'
import type {
  GhAccountBindingInventory,
  GhAccountBindingValidationResult
} from '../../../../shared/github/auth-types'
import { ghAccountBindingsEqual } from '../../../../shared/github/account-binding'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

const LOCAL_GH_ACCOUNT_IPC_TIMEOUT_MS = 30_000

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    promise.then(
      (value) => {
        window.clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        window.clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/** The paired server knows the repo by id; this machine by path. Local `gh` calls are bounded here. */
function callRepositoryGhAccountMethod<TResult>(
  runtimeTarget: RuntimeClientTarget,
  repo: Pick<Repo, 'id' | 'path'>,
  method: 'listBindableAccounts' | 'validateAccountBinding',
  params: Record<string, unknown>
): Promise<TResult> {
  const call = callRuntimeRpc<TResult>(
    runtimeTarget,
    `github.${method}`,
    {
      ...gitHubRepoParams(runtimeTarget, repo.id, { repoPath: repo.path, repoId: repo.id }),
      ...params
    },
    { timeoutMs: LOCAL_GH_ACCOUNT_IPC_TIMEOUT_MS }
  )
  return runtimeTarget.kind === 'environment'
    ? call
    : withTimeout(call, LOCAL_GH_ACCOUNT_IPC_TIMEOUT_MS, method)
}

export function listRepositoryGhBindableAccounts(
  runtimeTarget: RuntimeClientTarget,
  repo: Pick<Repo, 'id' | 'path'>,
  options: { refreshCapability?: boolean } = {}
): Promise<GhAccountBindingInventory> {
  return callRepositoryGhAccountMethod<GhAccountBindingInventory>(
    runtimeTarget,
    repo,
    'listBindableAccounts',
    { refreshCapability: options.refreshCapability }
  )
}

export function validateRepositoryGhAccountBinding(
  runtimeTarget: RuntimeClientTarget,
  repo: Repo,
  binding: GhAccountBinding
): Promise<GhAccountBindingValidationResult> {
  return callRepositoryGhAccountMethod<GhAccountBindingValidationResult>(
    runtimeTarget,
    repo,
    'validateAccountBinding',
    { host: binding.host, user: binding.user }
  )
}

/** False when an older remote runtime silently strips `ghAccount`, which the UI surfaces as "not enforced". */
export function isGhAccountBindingEnforced(
  requested: GhAccountBinding | null,
  echoed: Repo['ghAccount'] | null | undefined
): boolean {
  if (!requested) {
    return !echoed
  }
  return ghAccountBindingsEqual(requested, echoed ?? null)
}
