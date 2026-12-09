import type { AppState } from '@/store/types'
import type { QuirkyHooks } from '../../../shared/quirky-yaml-hook-types'
import { resolveHookCommandSourcePolicy } from '../../../shared/hook-command-source-policy'
import { hashQuirkyHookScript, type QuirkyHookScriptKind } from './quirky-hook-trust'
import {
  checkRuntimeHooks,
  readRuntimeIssueCommand,
  type IssueCommandReadResult
} from '@/runtime/runtime-hooks-client'
import { MODAL_DISMISSED_KEY } from '@/store/slices/modal-slot-dismissal'
import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host'
import { isFolderRepo } from '../../../shared/repo-kind'

export type HookScriptKind = QuirkyHookScriptKind

const NEVER_CANCEL_TRUST_CHECK = (): boolean => false

// Serialize the singleton modal callback so overlapping worktree actions cannot replace it.
let trustPromptChain: Promise<unknown> = Promise.resolve()

function enqueueTrustPrompt<T>(task: () => Promise<T>): Promise<T> {
  const next = trustPromptChain.then(task, task)
  trustPromptChain = next.catch(() => undefined)
  return next
}

export function __resetTrustPromptChainForTests(): void {
  trustPromptChain = Promise.resolve()
}

function getSetupTrustContent(yamlHooks: QuirkyHooks | null): string {
  const defaultTabCommands = (yamlHooks?.defaultTabs ?? [])
    .map((tab, index) => {
      const command = tab.command?.trim()
      if (!command) {
        return null
      }
      const label = tab.title ? ` ${tab.title}` : ''
      return `# defaultTabs[${index + 1}]${label}\n${command}`
    })
    .filter((entry): entry is string => entry !== null)
  return [yamlHooks?.scripts?.setup?.trim(), ...defaultTabCommands].filter(Boolean).join('\n\n')
}

function getVmRecipeTrustContent(yamlHooks: QuirkyHooks | null): string {
  return (yamlHooks?.environmentRecipes ?? [])
    .map((recipe) =>
      [
        `# environmentRecipes.${recipe.id}`,
        `name: ${recipe.name}`,
        recipe.description ? `description: ${recipe.description}` : null,
        `create: ${recipe.create}`,
        recipe.suspend ? `suspend: ${recipe.suspend}` : null,
        recipe.resume ? `resume: ${recipe.resume}` : null,
        recipe.destroyDisabled
          ? 'destroy: none'
          : recipe.destroy
            ? `destroy: ${recipe.destroy}`
            : null
      ]
        .filter((entry): entry is string => entry !== null)
        .join('\n')
    )
    .join('\n\n')
}

function findHookRepo(state: AppState, repoId: string, hostId?: ExecutionHostId) {
  return hostId
    ? state.repos.find((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === hostId)
    : state.repos.find((repo) => repo.id === repoId)
}

/**
 * Host that inspects the repo's hooks: a runtime owner the caller captured (a server-owned SSH
 * repo runs there), else the given host, else the repo row's own. Never the focused host.
 */
function hookRepoOwnerHostId(
  state: AppState,
  repoId: string,
  hostId?: ExecutionHostId,
  runtimeOwnerEnvironmentId?: string | null
): ExecutionHostId {
  const ownerEnvironmentId = runtimeOwnerEnvironmentId?.trim()
  if (ownerEnvironmentId) {
    return toRuntimeExecutionHostId(ownerEnvironmentId)
  }
  const rows = hostId ? [] : state.repos.filter((entry) => entry.id === repoId)
  // Why: with the id on two hosts, trusting one row's script could run the other's unseen.
  if (rows.length > 1) {
    throw new Error('The project exists on more than one host.')
  }
  const repo = rows[0] ?? null
  const ownerHostId = hostId ?? (repo ? getRepoExecutionHostId(repo) : null)
  if (!ownerHostId) {
    throw new Error('The project host is unknown.')
  }
  return ownerHostId
}

function canUseRepoWideTrust(state: AppState, repoId: string): boolean {
  const hasDuplicateRepoId = state.repos.filter((repo) => repo.id === repoId).length > 1
  return Boolean(state.trustedQuirkyHooks[repoId]?.all) && !hasDuplicateRepoId
}

async function confirmScriptContent(
  state: AppState,
  repoId: string,
  scriptKind: HookScriptKind,
  scriptContent: string,
  hostId?: ExecutionHostId,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK,
  reviewOnly = false
): Promise<'run' | 'skip'> {
  if (isCancelled()) {
    return 'skip'
  }
  if (canUseRepoWideTrust(state, repoId) || !scriptContent) {
    return 'run'
  }

  const contentHash = await hashQuirkyHookScript(scriptContent)
  if (isCancelled()) {
    return 'skip'
  }
  const uniqueRepo = state.repos.filter((repo) => repo.id === repoId).length === 1
  const existingHash = uniqueRepo
    ? state.trustedQuirkyHooks[repoId]?.[scriptKind]?.contentHash
    : undefined
  if (existingHash === contentHash) {
    return 'run'
  }

  const repo = findHookRepo(state, repoId, hostId)
  const repoName = repo?.displayName ?? 'this repository'
  const previouslyApproved = Boolean(existingHash)

  return new Promise<'run' | 'skip'>((resolve) => {
    let settled = false
    const settle = (decision: 'run' | 'skip'): void => {
      if (settled) {
        return
      }
      settled = true
      resolve(decision)
    }
    state.openModal('confirm-quirky-yaml-hooks', {
      repoId,
      repoName,
      scriptKind,
      scriptContent,
      contentHash,
      previouslyApproved,
      allowRepoWide: uniqueRepo,
      reviewOnly,
      ...(scriptKind === 'archive' && repo && isFolderRepo(repo)
        ? { sharedFolder: repo.path }
        : {}),
      onResolve: settle,
      // Why: eviction must fail closed without stranding the singleton trust queue.
      [MODAL_DISMISSED_KEY]: () => settle('skip')
    })
  })
}

function getIssueCommandTrustContent(result: IssueCommandReadResult): string {
  if (result.source === 'local') {
    return (result.localContent ?? '').trim()
  }
  if (result.source === 'shared') {
    return (result.sharedContent ?? '').trim()
  }
  return ''
}

async function confirmIssueCommandReadResult(
  state: AppState,
  repoId: string,
  hostId: ExecutionHostId,
  result: IssueCommandReadResult,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK
): Promise<'run' | 'skip'> {
  if (isCancelled()) {
    return 'skip'
  }
  if (result.source === 'local') {
    return 'run'
  }
  if (result.status === 'error') {
    return 'skip'
  }
  return confirmScriptContent(
    state,
    repoId,
    'issueCommand',
    getIssueCommandTrustContent(result),
    hostId,
    isCancelled
  )
}

export type ConfirmedRuntimeIssueCommand = {
  result: IssueCommandReadResult
  template: string
  trustDecision: 'run' | 'skip'
}

function confirmRuntimeIssueCommandRead(
  state: AppState,
  repoId: string,
  hostId: ExecutionHostId,
  result: IssueCommandReadResult,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK
): Promise<ConfirmedRuntimeIssueCommand> {
  return enqueueTrustPrompt(async () => ({
    result,
    template: getIssueCommandTrustContent(result),
    trustDecision: await confirmIssueCommandReadResult(state, repoId, hostId, result, isCancelled)
  }))
}

export async function readAndConfirmRuntimeIssueCommand(
  state: AppState,
  repoId: string,
  hostId: ExecutionHostId,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK
): Promise<ConfirmedRuntimeIssueCommand> {
  let result: IssueCommandReadResult
  try {
    result = await readRuntimeIssueCommand(hookRepoOwnerHostId(state, repoId, hostId), repoId)
  } catch {
    result = {
      status: 'error',
      localContent: null,
      sharedContent: null,
      effectiveContent: null,
      localFilePath: '',
      source: 'none'
    }
  }
  return confirmRuntimeIssueCommandRead(state, repoId, hostId, result, isCancelled)
}

export async function approveSharedFolderArchive(
  get: () => AppState,
  repoId: string,
  hostId: ExecutionHostId | undefined,
  runtimeOwnerEnvironmentId: string | null | undefined
): Promise<string | undefined> {
  return enqueueTrustPrompt(async () => {
    const state = get()
    const repo = findHookRepo(state, repoId, hostId)
    if (!repo || !isFolderRepo(repo)) {
      return undefined
    }
    const local = repo.hookSettings?.scripts.archive?.trim()
    const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
      hasLocalScript: Boolean(local)
    })
    let script = local ?? ''
    if (policy !== 'local-only') {
      const result = await checkRuntimeHooks(
        hookRepoOwnerHostId(state, repoId, hostId, runtimeOwnerEnvironmentId),
        repoId
      )
      if (result.status === 'error') {
        throw new Error('Could not inspect the folder archive script.')
      }
      const shared = result.hooks?.scripts.archive?.trim()
      script = policy === 'run-both' ? [shared, local].filter(Boolean).join('\n') : (shared ?? '')
    }
    if (
      !script ||
      (await confirmScriptContent(state, repoId, 'archive', script, hostId)) !== 'run'
    ) {
      return undefined
    }
    return hashQuirkyHookScript(script)
  })
}

export async function ensureHooksConfirmed(
  // Why a getter: a caller that queues behind an earlier prompt must see the trust it recorded.
  stateOrGetter: AppState | (() => AppState),
  repoId: string,
  scriptKind: HookScriptKind,
  hostId?: ExecutionHostId,
  runtimeOwnerEnvironmentId?: string | null,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK,
  inspection?: { baseRef?: string; onApprovedHash?: (hash: string) => void; reviewOnly?: boolean }
): Promise<'run' | 'skip'> {
  return enqueueTrustPrompt(async () => {
    if (isCancelled()) {
      return 'skip'
    }
    const state = typeof stateOrGetter === 'function' ? stateOrGetter() : stateOrGetter
    if (!inspection && canUseRepoWideTrust(state, repoId)) {
      return 'run'
    }

    let scriptContent = ''
    try {
      if (scriptKind === 'issueCommand') {
        // Local overrides are user-owned; only shared quirky.yaml commands need repo trust.
        // Why: hostId disambiguates duplicate repo ids on the local IPC path,
        // matching the checkRuntimeHooks call below.
        const result = await readRuntimeIssueCommand(
          hookRepoOwnerHostId(state, repoId, hostId, runtimeOwnerEnvironmentId),
          repoId
        )
        if (result.source === 'local') {
          return 'run'
        }
        if (result.status === 'error') {
          return 'skip'
        }
        if (result.source !== 'shared') {
          return 'run'
        }
        scriptContent = (result.sharedContent ?? '').trim()
      } else {
        const repo = findHookRepo(state, repoId, hostId)
        const localScript = repo?.hookSettings?.scripts?.[scriptKind]?.trim()
        const sourcePolicy = resolveHookCommandSourcePolicy(
          repo?.hookSettings?.commandSourcePolicy,
          {
            hasLocalScript: Boolean(localScript)
          }
        )
        if (sourcePolicy === 'local-only') {
          return 'run'
        }
        const result = await checkRuntimeHooks(
          hookRepoOwnerHostId(state, repoId, hostId, runtimeOwnerEnvironmentId),
          repoId,
          scriptKind === 'setup' ? inspection?.baseRef : undefined
        )
        if (result.status === 'error') {
          return 'skip'
        }
        const yamlHooks = (result.hooks as QuirkyHooks | null) ?? null
        scriptContent =
          scriptKind === 'setup'
            ? getSetupTrustContent(yamlHooks)
            : scriptKind === 'vmRecipe'
              ? getVmRecipeTrustContent(yamlHooks)
              : (yamlHooks?.scripts?.[scriptKind] ?? '').trim()
      }
    } catch {
      // Fail closed: if we cannot inspect the script, we cannot trust it.
      return 'skip'
    }

    const decision = await confirmScriptContent(
      state,
      repoId,
      scriptKind,
      scriptContent,
      hostId,
      isCancelled,
      inspection?.reviewOnly
    )
    if (decision === 'run' && scriptContent && inspection?.onApprovedHash) {
      inspection.onApprovedHash(await hashQuirkyHookScript(scriptContent))
    }
    return isCancelled() ? 'skip' : decision
  })
}

export async function confirmSharedFolderArchive(
  state: AppState,
  workspaceName: string,
  content: string
): Promise<string | undefined> {
  return enqueueTrustPrompt(async () => {
    const hash = await hashQuirkyHookScript(content)
    const { promise, resolve } = Promise.withResolvers<boolean>()
    state.openModal('confirm-quirky-yaml-hooks', {
      repoName: workspaceName,
      scriptKind: 'archive',
      scriptContent: content,
      localFolderArchive: true,
      onResolve: (decision: 'run' | 'skip') => resolve(decision === 'run'),
      [MODAL_DISMISSED_KEY]: () => resolve(false)
    })
    return (await promise) ? hash : undefined
  })
}
