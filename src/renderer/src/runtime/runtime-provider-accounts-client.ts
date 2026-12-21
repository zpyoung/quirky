import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState,
  ProviderAccountListErrors,
  ProviderAccountPresentationEdit
} from '../../../shared/managed-account-types'
import type { RateLimitState } from '../../../shared/rate-limit-types'
import type { RuntimeRpcResponse } from '../../../shared/runtime-rpc-envelope'
import { callRuntimeRpc } from './runtime-rpc-client'
import { RuntimeRpcCallError } from './runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'

// Mirrors QuirkyRuntime.getAccountsSnapshot() / the accounts.subscribe payload.
export type ProviderAccountsSnapshot = {
  claude: ClaudeRateLimitAccountsState
  codex: CodexRateLimitAccountsState
  rateLimits: RateLimitState | null
  // Why: a partial local load substitutes an empty state for the failed
  // provider; consumers must not treat that half as an authoritative roster.
  failedProviders?: ('claude' | 'codex')[]
}

type ProviderAccountSelection = {
  accountId: string | null
  runtime: 'host' | 'wsl'
  wslDistro?: string | null
}

type ProviderAccountsSubscriptionMessage = {
  type: 'ready' | 'snapshot' | 'end'
  snapshot?: ProviderAccountsSnapshot
}

const REMOTE_ACCOUNTS_FIRST_SNAPSHOT_TIMEOUT_MS = 15_000
// Why: the server applies a selection before it awaits provider usage
// refreshes, and those refreshes can crawl behind broken auth. Give the call
// room to finish instead of reporting failure for an applied switch.
const REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS = 30_000
const pendingProviderAccountsSnapshots = new Map<string, Promise<ProviderAccountsSnapshot>>()

export function getProviderAccountsOwnerKey(target: RuntimeClientTarget): string {
  // Why: environment ids are user-controlled strings; prefix the target kind
  // so a remote id such as “local” cannot share the desktop's pending read.
  return target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
}

export type ProviderAccountsWatcher = {
  close: () => void
}

export function emptyClaudeAccountsState(): ClaudeRateLimitAccountsState {
  return { accounts: [], activeAccountId: null, activeAccountIdsByRuntime: { host: null, wsl: {} } }
}

export function emptyCodexAccountsState(): CodexRateLimitAccountsState {
  return { accounts: [], activeAccountId: null, activeAccountIdsByRuntime: { host: null, wsl: {} } }
}

function providerAccountsLoadError(provider: 'Claude' | 'Codex', cause: unknown): Error {
  const message = String((cause as Error)?.message ?? cause)
  return new Error(`Could not load ${provider} accounts: ${message}`)
}

// Watches the provider-account snapshot for whichever runtime owns accounts.
// Local: a one-shot read (the pane refetches after each mutation). Remote: a live
// accounts.subscribe stream — the ready message carries the current snapshot
// synchronously and later broadcasts deliver refreshed usage. accounts.list is
// deliberately avoided there: with usage refresh it blocks behind broken auth
// for minutes, and hosts too old to skip the refresh ignore the flag.
export function watchProviderAccounts(
  target: RuntimeClientTarget,
  handlers: {
    onSnapshot: (snapshot: ProviderAccountsSnapshot) => void
    onError: (error: unknown) => void
    /** Remote only: the stream ended after its first snapshot, so later usage is unverifiable. */
    onClosedAfterSnapshot?: () => void
  }
): ProviderAccountsWatcher {
  if (target.kind === 'local') {
    let closed = false
    void callRuntimeRpc<ProviderAccountsSnapshot & { listErrors?: ProviderAccountListErrors }>(
      target,
      'accounts.list',
      { refreshUsage: false }
    ).then(
      ({ claude, codex, listErrors }) => {
        if (closed) {
          return
        }
        const errors = [
          ...(listErrors?.claude ? [providerAccountsLoadError('Claude', listErrors.claude)] : []),
          ...(listErrors?.codex ? [providerAccountsLoadError('Codex', listErrors.codex)] : [])
        ]
        if (errors.length === 2) {
          handlers.onError(
            new AggregateError(errors, errors.map((error) => error.message).join(' '))
          )
          return
        }
        const failedProviders: ('claude' | 'codex')[] = []
        if (listErrors?.claude) {
          failedProviders.push('claude')
        }
        if (listErrors?.codex) {
          failedProviders.push('codex')
        }
        handlers.onSnapshot({
          claude: listErrors?.claude ? emptyClaudeAccountsState() : claude,
          codex: listErrors?.codex ? emptyCodexAccountsState() : codex,
          rateLimits: null,
          ...(failedProviders.length > 0 ? { failedProviders } : {})
        })
        // Why: publish the healthy provider first so one-shot consumers keep it,
        // but re-check closed since an onSnapshot handler may close the watcher.
        for (const error of errors) {
          if (!closed) {
            handlers.onError(error)
          }
        }
      },
      (error: unknown) => {
        if (!closed) {
          handlers.onError(error)
        }
      }
    )
    return {
      close: () => {
        closed = true
      }
    }
  }

  let closed = false
  let unsubscribe: (() => void) | null = null
  let receivedSnapshot = false
  // Why: a subscription that never produces a first snapshot looks identical
  // to a loading state; surface it as an error so the pane can say so.
  const firstSnapshotTimer = window.setTimeout(() => {
    if (!closed && !receivedSnapshot) {
      handlers.onError(new Error('Timed out waiting for remote provider accounts.'))
    }
  }, REMOTE_ACCOUNTS_FIRST_SNAPSHOT_TIMEOUT_MS)

  void window.api.runtimeEnvironments
    .subscribe(
      {
        selector: target.environmentId,
        method: 'accounts.subscribe',
        timeoutMs: REMOTE_ACCOUNTS_FIRST_SNAPSHOT_TIMEOUT_MS
      },
      {
        onResponse: (response) => {
          if (closed) {
            return
          }
          const typed = response as RuntimeRpcResponse<ProviderAccountsSubscriptionMessage>
          if (typed.ok === false) {
            handlers.onError(new RuntimeRpcCallError(typed))
            return
          }
          const message = typed.result
          if ((message.type === 'ready' || message.type === 'snapshot') && message.snapshot) {
            receivedSnapshot = true
            handlers.onSnapshot(message.snapshot)
          }
        },
        onError: (error) => {
          if (!closed) {
            handlers.onError(new Error(error.message))
          }
        },
        onClose: () => {
          if (closed) {
            return
          }
          if (!receivedSnapshot) {
            handlers.onError(new Error('Remote provider account subscription closed.'))
          } else {
            handlers.onClosedAfterSnapshot?.()
          }
        }
      }
    )
    .then((handle) => {
      unsubscribe = handle.unsubscribe
      if (closed) {
        unsubscribe()
      }
    })
    .catch((error: unknown) => {
      if (!closed) {
        handlers.onError(error)
      }
    })

  return {
    close: () => {
      closed = true
      window.clearTimeout(firstSnapshotTimer)
      unsubscribe?.()
    }
  }
}

// One-shot convenience over watchProviderAccounts for surfaces that only need
// the current snapshot (status-bar switcher menus).
export function fetchProviderAccountsSnapshot(
  target: RuntimeClientTarget
): Promise<ProviderAccountsSnapshot> {
  const ownerKey = getProviderAccountsOwnerKey(target)
  const pending = pendingProviderAccountsSnapshots.get(ownerKey)
  if (pending) {
    return pending
  }

  const request = new Promise<ProviderAccountsSnapshot>((resolve, reject) => {
    const watcher = watchProviderAccounts(target, {
      onSnapshot: (snapshot) => {
        watcher.close()
        resolve(snapshot)
      },
      onError: (error) => {
        watcher.close()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  })
  pendingProviderAccountsSnapshots.set(ownerKey, request)
  const clearPending = (): void => {
    if (pendingProviderAccountsSnapshots.get(ownerKey) === request) {
      pendingProviderAccountsSnapshots.delete(ownerKey)
    }
  }
  // Why: both status-bar switchers mount together; share their in-flight read
  // without caching the result past completion or across account owners.
  void request.then(clearPending, clearPending)
  return request
}

export function selectClaudeProviderAccount(
  target: RuntimeClientTarget,
  selection: ProviderAccountSelection
): Promise<ClaudeRateLimitAccountsState> {
  return callRuntimeRpc<ClaudeRateLimitAccountsState>(
    target,
    'accounts.selectClaude',
    { accountId: selection.accountId },
    { timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS }
  )
}

export function selectCodexProviderAccount(
  target: RuntimeClientTarget,
  selection: ProviderAccountSelection
): Promise<CodexRateLimitAccountsState> {
  return callRuntimeRpc<CodexRateLimitAccountsState>(
    target,
    'accounts.selectCodex',
    { accountId: selection.accountId },
    { timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS }
  )
}

export function removeClaudeProviderAccount(
  target: RuntimeClientTarget,
  accountId: string
): Promise<ClaudeRateLimitAccountsState> {
  return callRuntimeRpc<ClaudeRateLimitAccountsState>(
    target,
    'accounts.removeClaude',
    { accountId },
    { timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS }
  )
}

export function removeCodexProviderAccount(
  target: RuntimeClientTarget,
  accountId: string
): Promise<CodexRateLimitAccountsState> {
  return callRuntimeRpc<CodexRateLimitAccountsState>(
    target,
    'accounts.removeCodex',
    { accountId },
    { timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS }
  )
}

/** This machine's account rosters; null for one that could not be read. */
export async function readOwnProviderAccountRosters(): Promise<{
  claude: ClaudeRateLimitAccountsState | null
  codex: CodexRateLimitAccountsState | null
}> {
  const snapshot = await fetchProviderAccountsSnapshot({ kind: 'local' }).catch(() => null)
  return {
    claude: snapshot?.failedProviders?.includes('claude') ? null : (snapshot?.claude ?? null),
    codex: snapshot?.failedProviders?.includes('codex') ? null : (snapshot?.codex ?? null)
  }
}

export async function updateProviderAccountPresentation<P extends 'claude' | 'codex'>(
  target: RuntimeClientTarget,
  provider: P,
  edit: ProviderAccountPresentationEdit
): Promise<ProviderAccountsSnapshot[P]> {
  const result = await callRuntimeRpc<ProviderAccountsSnapshot>(
    target,
    'accounts.updatePresentation',
    { provider, ...edit },
    { timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS }
  )
  return result[provider]
}
