import type { QuirkyHooks } from '../../../shared/quirky-yaml-hook-types'
import type { ExecutionHostId } from '../../../shared/execution-host'
import type { SetupScriptImportCandidate } from '../../../shared/setup-script-imports'
import { callRuntimeRpc } from './runtime-rpc-client'
import { ipcOrRuntimeTargetForHostId } from './runtime-client-target'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'

/** The repo's own host: a server's runtime, or this app (with `hostId`) for local and SSH repos. */
function getHookInspectionTarget(hostId: ExecutionHostId): RuntimeClientTarget {
  const target = ipcOrRuntimeTargetForHostId(hostId)
  if (!target) {
    throw new Error('The project host is unresolved.')
  }
  return target
}

export type HookCheckResult = {
  status?: 'ok' | 'error'
  hasHooks: boolean
  hooks: QuirkyHooks | null
  mayNeedUpdate: boolean
  approvedAutomationSetupHash?: string
}

export type IssueCommandReadResult = {
  status?: 'ok' | 'error'
  localContent: string | null
  sharedContent: string | null
  effectiveContent: string | null
  localFilePath: string
  source: 'local' | 'shared' | 'none'
  localUntracked?: true
}

function callRepoHooksMethod<T>(
  hostId: ExecutionHostId,
  method: string,
  params: { repo: string; setupBaseRef?: string; content?: string }
): Promise<T> {
  const target = getHookInspectionTarget(hostId)
  // a paired server knows its own repos by its own host ids, so only this machine gets ours
  const owner = target.kind === 'local' ? { repoHostId: hostId } : {}
  return callRuntimeRpc<T>(target, method, { ...params, ...owner }, { timeoutMs: 15_000 })
}

export async function checkRuntimeHooks(
  hostId: ExecutionHostId,
  repoId: string,
  setupBaseRef?: string
): Promise<HookCheckResult> {
  return callRepoHooksMethod(hostId, 'repo.hooksCheck', {
    repo: repoId,
    ...(setupBaseRef !== undefined ? { setupBaseRef } : {})
  })
}

export async function inspectRuntimeSetupScriptImports(
  hostId: ExecutionHostId,
  repoId: string
): Promise<SetupScriptImportCandidate[]> {
  return callRepoHooksMethod(hostId, 'repo.setupScriptImports', { repo: repoId })
}

export async function readRuntimeIssueCommand(
  hostId: ExecutionHostId,
  repoId: string
): Promise<IssueCommandReadResult> {
  return callRepoHooksMethod(hostId, 'repo.issueCommandRead', { repo: repoId })
}

export async function writeRuntimeIssueCommand(
  hostId: ExecutionHostId,
  repoId: string,
  content: string
): Promise<void> {
  await callRepoHooksMethod(hostId, 'repo.issueCommandWrite', { repo: repoId, content })
}
