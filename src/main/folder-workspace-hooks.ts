import { createHash } from 'node:crypto'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { isRepoOnCatalogHost } from '../shared/execution-host'
import { resolveHookCommandSourcePolicy } from '../shared/hook-command-source-policy'
import type { PersistedTrustedQuirkyHooks } from '../shared/quirky-yaml-hook-types'
import type { Repo } from '../shared/repo-types'
import type {
  CreateWorktreeResult,
  RemoveWorktreeResult,
  SetupDecision
} from '../shared/worktree/create-types'
import type { WorktreePortBlock } from '../shared/worktree/port-block-types'
import { getEffectiveHooksFromConfig, getEffectiveSetupRunPolicy } from './effective-hook-config'
import { loadHooks, runResolvedHook } from './hooks'
import { getSetupRunnerEnvVars } from './setup-hook-env-vars'
import { buildPosixRunnerScript } from './setup-runner-script-text'
import { gateWorktreeRemovalOnArchiveHook } from './worktree-archive-hook-gate'

export type FolderHookWorkspace = {
  id: string
  name: string
  path: string
  portBlock?: WorktreePortBlock | null
}
type HookApproval = {
  explicit?: boolean
  trusted?: PersistedTrustedQuirkyHooks
  uniqueRepoId?: boolean
  contentHash?: string
}

const runnerDirectories = new Map<string, string>()

export async function removeFolderWorkspaceSetupRunner(workspaceId: string): Promise<void> {
  const directory = runnerDirectories.get(workspaceId)
  if (directory) {
    runnerDirectories.delete(workspaceId)
    await rm(directory, { recursive: true, force: true }).catch((error) =>
      console.warn('[folder-workspace] setup runner cleanup failed:', error)
    )
  }
}

function readFolderHook(repo: Repo, kind: 'setup' | 'archive', approval: HookApproval) {
  const yaml = loadHooks(repo.path)
  const command = getEffectiveHooksFromConfig(repo, yaml)?.scripts[kind]
  const shared = yaml?.scripts[kind]?.trim()
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(repo.hookSettings?.scripts[kind]?.trim())
  })
  if (!command || !shared || policy === 'local-only' || approval.explicit) {
    return { command, approved: true }
  }
  const saved = approval.uniqueRepoId ? approval.trusted?.[repo.id] : undefined
  const hash = createHash('sha256').update(shared).digest('hex')
  return {
    command,
    approved: Boolean(saved?.all) || hash === (approval.contentHash ?? saved?.[kind]?.contentHash)
  }
}

export async function prepareFolderWorkspaceSetup(args: {
  repo: Repo
  workspace: FolderHookWorkspace
  decision?: SetupDecision
  approval: HookApproval
  runInProcess?: boolean
}): Promise<Pick<CreateWorktreeResult, 'setup' | 'warning'>> {
  const { repo, workspace, decision, approval } = args
  if (!isRepoOnCatalogHost(repo) || decision === 'skip') {
    return {}
  }
  if (decision !== 'run' && getEffectiveSetupRunPolicy(repo) !== 'run-by-default') {
    return {}
  }
  try {
    const { command, approved } = readFolderHook(repo, 'setup', approval)
    if (!command) {
      return {}
    }
    if (!approved) {
      return { warning: 'Setup did not run: the shared setup script has not been approved.' }
    }
    if (args.runInProcess) {
      const result = await runResolvedHook('setup', workspace.path, repo, command, {
        workspace,
        portBlock: workspace.portBlock
      })
      return result.success
        ? {}
        : { warning: `Setup script failed for ${workspace.name}: ${result.output}` }
    }
    return {
      setup: await createFolderSetupRunner(
        repo.path,
        workspace,
        command,
        repo.hookSettings?.setupAgentStartupPolicy === 'wait-for-setup'
      )
    }
  } catch (error) {
    console.warn(
      `[folder-workspace] setup preparation failed for ${basename(workspace.path)}:`,
      error
    )
    return { warning: 'Setup did not run. Check the workspace setup script and try again.' }
  }
}

export async function createFolderSetupRunner(
  root: string,
  workspace: FolderHookWorkspace,
  command: string,
  waitForAgentStartup = false
): Promise<NonNullable<CreateWorktreeResult['setup']>> {
  const path = await mkdtemp(join(tmpdir(), 'quirky-folder-setup-'))
  const runnerScriptPath = join(path, 'setup.sh')
  try {
    const runner = buildPosixRunnerScript(command)
    const cleanup = 'command rm -f -- "$0"'
    await writeFile(runnerScriptPath, runner.replace('set -e\n', `${cleanup}\nset -e\n`), {
      mode: 0o600,
      flag: 'wx'
    })
  } catch (error) {
    await rm(path, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  runnerDirectories.set(workspace.id, path)
  return {
    runnerScriptPath,
    envVars: getSetupRunnerEnvVars({ path: root }, workspace.path, workspace.portBlock, workspace),
    waitForAgentStartup
  }
}

export async function runFolderWorkspaceArchive(args: {
  repo: Repo
  workspace: FolderHookWorkspace
  skip?: boolean
  allowFailure?: boolean
  approval: HookApproval
}): Promise<RemoveWorktreeResult> {
  const { repo, workspace, approval } = args
  if (!isRepoOnCatalogHost(repo)) {
    return repo.hookSettings?.scripts.archive?.trim()
      ? { archiveHookSkipped: { reason: 'skipped' } }
      : {}
  }
  const { command, approved } = readFolderHook(repo, 'archive', approval)
  if (!command) {
    return {}
  }
  if (!approved || args.skip) {
    return { archiveHookSkipped: { reason: 'skipped' } }
  }
  return runCapturedFolderArchive(repo.path, workspace, command, args.allowFailure)
}

export async function runCapturedFolderArchive(
  root: string,
  workspace: FolderHookWorkspace,
  command: string,
  allowFailure?: boolean
): Promise<RemoveWorktreeResult> {
  try {
    if (!(await stat(workspace.path)).isDirectory()) {
      return { archiveHookSkipped: { reason: 'checkout-missing' } }
    }
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return { archiveHookSkipped: { reason: 'checkout-missing' } }
    }
    throw error
  }
  const result = await runResolvedHook('archive', workspace.path, { path: root }, command, {
    workspace,
    portBlock: workspace.portBlock
  })
  const archiveHookOverride = gateWorktreeRemovalOnArchiveHook({
    worktreePath: workspace.path,
    result,
    allowFailure: allowFailure === true
  })
  return archiveHookOverride ? { archiveHookOverride } : { archiveHookRan: true }
}
