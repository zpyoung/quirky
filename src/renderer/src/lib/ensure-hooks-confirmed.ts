import type { AppState } from '@/store/types'
import type { QuirkyHooks } from '../../../shared/quirky-yaml-hook-types'
import { resolveHookCommandSourcePolicy } from '../../../shared/hook-command-source-policy'
import { getSetupTrustContent } from '../../../shared/quirky-hook-setup-config'
import { hashQuirkyHookScript, type QuirkyHookScriptKind } from './quirky-hook-trust'
import { getVmRecipeTrustContent } from './vm-recipe-trust-content'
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

/** A run carries the approved content's hash (empty content included) unless the whole repo is trusted. */
export type HookTrustApproval = { decision: 'run' | 'skip'; approvedContentHash?: string }

const SKIP: HookTrustApproval = { decision: 'skip' }
const RUN_ANY: HookTrustApproval = { decision: 'run' }

async function confirmScriptContent(
  state: AppState,
  repoId: string,
  scriptKind: HookScriptKind,
  scriptContent: string,
  hostId?: ExecutionHostId,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK,
  {
    createdBranchReview = false,
    reviewOnly = false,
    automationSetup = false,
    rememberedSetupHash
  }: {
    createdBranchReview?: boolean
    reviewOnly?: boolean
    automationSetup?: boolean
    rememberedSetupHash?: string
  } = {}
): Promise<HookTrustApproval> {
  if (isCancelled()) {
    return SKIP
  }
  const contentHash = await hashQuirkyHookScript(scriptContent)
  if (isCancelled()) {
    return SKIP
  }
  const approved: HookTrustApproval = { decision: 'run', approvedContentHash: contentHash }
  const uniqueRepo = state.repos.filter((repo) => repo.id === repoId).length === 1
  const existingHash = uniqueRepo
    ? state.trustedQuirkyHooks[repoId]?.[scriptKind]?.contentHash
    : undefined
  const repo = findHookRepo(state, repoId, hostId)
  if (
    !scriptContent ||
    canUseRepoWideTrust(state, repoId) ||
    existingHash === contentHash ||
    rememberedSetupHash === contentHash
  ) {
    return approved
  }

  const repoName = repo?.displayName ?? 'this repository'
  const previouslyApproved = Boolean(existingHash)

  const decision = await new Promise<'run' | 'skip'>((resolve) => {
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
      allowRepoWide: uniqueRepo && !createdBranchReview && !automationSetup,
      createdBranchReview,
      reviewOnly,
      automationSetup,
      ...(scriptKind === 'archive' && repo && isFolderRepo(repo)
        ? { sharedFolder: repo.path }
        : {}),
      onResolve: settle,
      // Why: eviction must fail closed without stranding the singleton trust queue.
      [MODAL_DISMISSED_KEY]: () => settle('skip')
    })
  })
  return decision === 'run' ? approved : SKIP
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

// A committed .quirky/issue-command came from the repo, so it needs the same trust as quirky.yaml.
function isUserOwnedIssueCommand(result: IssueCommandReadResult): boolean {
  return result.source === 'local' && result.localUntracked === true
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
  if (isUserOwnedIssueCommand(result)) {
    return 'run'
  }
  if (result.status === 'error') {
    return 'skip'
  }
  const approval = await confirmScriptContent(
    state,
    repoId,
    'issueCommand',
    getIssueCommandTrustContent(result),
    hostId,
    isCancelled
  )
  return approval.decision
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
    if (!script) {
      return undefined
    }
    const approval = await confirmScriptContent(state, repoId, 'archive', script, hostId)
    return approval.decision === 'run'
      ? (approval.approvedContentHash ?? (await hashQuirkyHookScript(script)))
      : undefined
  })
}

export async function ensureHooksConfirmed(
  ...args: Parameters<typeof ensureHooksApproved>
): Promise<'run' | 'skip'> {
  return (await ensureHooksApproved(...args)).decision
}

/**
 * Re-prompt with a created worktree's setup content that differs from what was approved.
 * Approving runs it for this workspace only; recording it would replace the primary checkout's
 * approval and re-prompt for that on the next create.
 */
export function confirmCreatedWorktreeSetupContent(
  getState: () => AppState,
  repoId: string,
  scriptContent: string,
  hostId?: ExecutionHostId
): Promise<HookTrustApproval> {
  return enqueueTrustPrompt(() =>
    confirmScriptContent(getState(), repoId, 'setup', scriptContent, hostId, undefined, {
      createdBranchReview: true
    })
  )
}

export async function ensureHooksApproved(
  // Why a getter: a caller that queues behind an earlier prompt must see the trust it recorded.
  stateOrGetter: AppState | (() => AppState),
  repoId: string,
  scriptKind: HookScriptKind,
  hostId?: ExecutionHostId,
  runtimeOwnerEnvironmentId?: string | null,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK,
  inspection?: {
    baseRef?: string
    onApprovedHash?: (hash: string) => void
    reviewOnly?: boolean
    automationSetup?: boolean
  }
): Promise<HookTrustApproval> {
  return enqueueTrustPrompt(async () => {
    if (isCancelled()) {
      return SKIP
    }
    const state = typeof stateOrGetter === 'function' ? stateOrGetter() : stateOrGetter
    if (!inspection && canUseRepoWideTrust(state, repoId)) {
      return RUN_ANY
    }

    let scriptContent = ''
    let rememberedSetupHash: string | undefined
    try {
      if (scriptKind === 'issueCommand') {
        // Repo-provided commands need trust; untracked user overrides do not.
        // Why: hostId disambiguates duplicate repo ids on the local IPC path,
        // matching the checkRuntimeHooks call below.
        const result = await readRuntimeIssueCommand(
          hookRepoOwnerHostId(state, repoId, hostId, runtimeOwnerEnvironmentId),
          repoId
        )
        if (isUserOwnedIssueCommand(result)) {
          return RUN_ANY
        }
        if (result.status === 'error') {
          return SKIP
        }
        if (result.source === 'none') {
          return RUN_ANY
        }
        scriptContent = getIssueCommandTrustContent(result)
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
          return RUN_ANY
        }
        const result = await checkRuntimeHooks(
          hookRepoOwnerHostId(state, repoId, hostId, runtimeOwnerEnvironmentId),
          repoId,
          scriptKind === 'setup' ? inspection?.baseRef : undefined
        )
        if (result.status === 'error') {
          return SKIP
        }
        if (scriptKind === 'setup' && inspection?.automationSetup) {
          rememberedSetupHash = result.approvedAutomationSetupHash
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
      return SKIP
    }

    const approval = await confirmScriptContent(
      state,
      repoId,
      scriptKind,
      scriptContent,
      hostId,
      isCancelled,
      {
        reviewOnly: inspection?.reviewOnly,
        automationSetup: inspection?.automationSetup,
        rememberedSetupHash
      }
    )
    if (isCancelled()) {
      return SKIP
    }
    if (approval.approvedContentHash !== undefined && (scriptKind === 'setup' || scriptContent)) {
      inspection?.onApprovedHash?.(approval.approvedContentHash)
    }
    return approval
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
