import { getSetupTrustContent } from '../shared/quirky-hook-setup-config'
import { lstat, mkdtemp, readdir, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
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
import { hashQuirkyHookTrustContent } from './created-worktree-setup-trust'
import { getErrorCode } from './git/worktree-operation-options'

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
const RUNNER_PREFIX = 'quirky-folder-setup-'
const RUNNER_NAME = /^quirky-folder-setup-([1-9]\d*)-[A-Za-z0-9]{6}$/

export async function sweepAbandonedFolderSetupRunners(): Promise<void> {
  const root = tmpdir()
  try {
    const entries = await readdir(root, { withFileTypes: true })
    for (const entry of entries) {
      const owner = entry.isDirectory() ? RUNNER_NAME.exec(entry.name)?.[1] : undefined
      const pid = Number(owner)
      if (!Number.isSafeInteger(pid) || pid === process.pid) {
        continue
      }
      try {
        process.kill(pid, 0)
      } catch (error) {
        // EPERM proves a process still owns the id; an unknown result must also keep the runner.
        if (getErrorCode(error) !== 'ESRCH') {
          continue
        }
        const path = join(root, entry.name)
        const stats = await lstat(path).catch(() => undefined)
        if (
          stats?.isDirectory() &&
          stats.uid === process.getuid?.() &&
          (stats.mode & 0o777) === 0o700
        ) {
          await unlink(join(path, 'setup.sh')).catch((error: unknown) => {
            if (getErrorCode(error) !== 'ENOENT') {
              throw error
            }
          })
          await rmdir(path).catch(() => {})
        }
      }
    }
  } catch (error) {
    console.warn('[folder-workspace] abandoned setup runner cleanup failed:', error)
  }
}

export async function removeFolderWorkspaceSetupRunner(workspaceId: string): Promise<void> {
  const directory = runnerDirectories.get(workspaceId)
  if (directory) {
    runnerDirectories.delete(workspaceId)
    await rm(directory, { recursive: true, force: true }).catch((error) =>
      console.warn('[folder-workspace] setup runner cleanup failed:', error)
    )
  }
}

function readFolderSetup(repo: Repo, approval: HookApproval) {
  const yaml = loadHooks(repo.path)
  const command = getEffectiveHooksFromConfig(repo, yaml)?.scripts.setup
  // Folder creates do not launch YAML default tabs, so their review includes only the scripts.
  const scriptContent = getSetupTrustContent(yaml && { scripts: yaml.scripts })
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(repo.hookSettings?.scripts.setup?.trim())
  })
  if (!command || !scriptContent || policy === 'local-only') {
    return { command, approved: true }
  }
  const saved = approval.uniqueRepoId ? approval.trusted?.[repo.id] : undefined
  const hash = hashQuirkyHookTrustContent(scriptContent)
  const setupTrustMismatch =
    approval.contentHash !== undefined && hash !== approval.contentHash
      ? { scriptContent, contentHash: hash }
      : undefined
  return {
    command,
    approved:
      approval.contentHash !== undefined
        ? !setupTrustMismatch
        : approval.explicit || Boolean(saved?.all) || hash === saved?.setup?.contentHash,
    setupTrustMismatch
  }
}

export async function prepareFolderWorkspaceSetup(args: {
  repo: Repo
  workspace: FolderHookWorkspace
  decision?: SetupDecision
  approval: HookApproval
  runInProcess?: boolean
}): Promise<Pick<CreateWorktreeResult, 'setup' | 'warning' | 'setupTrustMismatch'>> {
  const { repo, workspace, decision, approval } = args
  if (!isRepoOnCatalogHost(repo) || decision === 'skip') {
    return {}
  }
  if (decision !== 'run' && getEffectiveSetupRunPolicy(repo) !== 'run-by-default') {
    return {}
  }
  try {
    const { command, approved, setupTrustMismatch } = readFolderSetup(repo, approval)
    if (!command) {
      return {}
    }
    if (!approved) {
      return {
        warning: 'Setup did not run: the shared setup script has not been approved.',
        ...(setupTrustMismatch ? { setupTrustMismatch } : {})
      }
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
  const path = await mkdtemp(join(tmpdir(), `${RUNNER_PREFIX}${process.pid}-`))
  const runnerScriptPath = join(path, 'setup.sh')
  try {
    const runner = buildPosixRunnerScript(command)
    const cleanup = 'command rm -f -- "$0"; command rmdir -- "${0%/*}"'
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
