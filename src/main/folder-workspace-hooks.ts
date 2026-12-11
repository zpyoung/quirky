import { getSetupTrustContent } from '../shared/quirky-hook-setup-config'
import { lstatSync, realpathSync, rmdirSync, unlinkSync, type BigIntStats } from 'node:fs'
import { lstat, mkdtemp, open, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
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

type RunnerRoot = { path: string; stats: BigIntStats }
type RunnerRecord = { root: RunnerRoot; name: string; marker: string }

const runnerDirectories = new Map<string, RunnerRecord>()
const RUNNER_PREFIX = 'quirky-folder-setup-'
const RUNNER_NAME = /^quirky-folder-setup-([1-9]\d*)-[A-Za-z0-9]{6}$/
const RUNNER_SCRIPT = 'setup.sh'

function sameInode(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino
}

async function readRunnerStat(path: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (getErrorCode(error) !== 'ENOENT') {
      throw error
    }
  }
}

async function readRunnerRoot(): Promise<RunnerRoot | undefined> {
  const configured = resolve(tmpdir())
  const stats = await readRunnerStat(configured)
  if (!stats?.isDirectory()) {
    return
  }
  // macOS can spell the same temp root under /var and /private/var.
  const path = await realpath(configured)
  const canonical = await readRunnerStat(path)
  if (canonical?.isDirectory() && sameInode(stats, canonical)) {
    return { path, stats }
  }
}

function isPrivateRunnerFile(stats: BigIntStats, uid: bigint): boolean {
  return (
    stats.isFile() && stats.uid === uid && (stats.mode & 0o7777n) === 0o600n && stats.nlink === 1n
  )
}

// Bind the marker to this directory name and inode, not to a reusable pathname.
function runnerMarkerPrefix(name: string, directory: BigIntStats): string {
  return `.runner-v1-${name}-${directory.dev}-${directory.ino}-`
}

function isOwnerGone(pid: number): boolean {
  if (pid === process.pid) {
    return false
  }
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return getErrorCode(error) === 'ESRCH'
  }
}

async function discardRunnerRecord(
  root: RunnerRoot,
  name: string,
  eligibility: { marker: string } | { pid: number; beforeNs: bigint }
): Promise<void> {
  const ownerUid = process.getuid?.()
  if (ownerUid === undefined) {
    return
  }
  const uid = BigInt(ownerUid)
  const path = join(root.path, name)
  const directory = await readRunnerStat(path)
  if (
    !directory?.isDirectory() ||
    directory.uid !== uid ||
    directory.dev !== root.stats.dev ||
    (directory.mode & 0o7777n) !== 0o700n
  ) {
    return
  }
  const prefix = runnerMarkerPrefix(name, directory)
  const entries = await readdir(path)
  const marker = entries.find((entry) => entry.startsWith(prefix))
  if (
    !marker ||
    !/^\d+-\d+$/.test(marker.slice(prefix.length)) ||
    entries.some((entry) => entry !== marker && entry !== RUNNER_SCRIPT) ||
    ('marker' in eligibility && marker !== eligibility.marker)
  ) {
    return
  }
  const markerPath = join(path, marker)
  const scriptPath = join(path, RUNNER_SCRIPT)
  const mark = await readRunnerStat(markerPath)
  const script = await readRunnerStat(scriptPath)
  if (
    !mark ||
    !isPrivateRunnerFile(mark, uid) ||
    mark.size !== 0n ||
    (script &&
      (!isPrivateRunnerFile(script, uid) || marker !== `${prefix}${script.dev}-${script.ino}`))
  ) {
    return
  }
  if (
    'pid' in eligibility &&
    (directory.ctimeNs >= eligibility.beforeNs ||
      mark.ctimeNs >= eligibility.beforeNs ||
      (script && script.ctimeNs >= eligibility.beforeNs) ||
      !isOwnerGone(eligibility.pid))
  ) {
    return
  }
  const unchangedDirectory = (): boolean => {
    const currentRoot = lstatSync(root.path, { bigint: true, throwIfNoEntry: false })
    const current = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    return (
      currentRoot?.isDirectory() === true &&
      sameInode(root.stats, currentRoot) &&
      current?.isDirectory() === true &&
      sameInode(directory, current) &&
      realpathSync(path) === path
    )
  }
  const readCurrent = { bigint: true, throwIfNoEntry: false } as const
  const current = lstatSync(path, readCurrent)
  const currentMark = lstatSync(markerPath, readCurrent)
  const currentScript = lstatSync(scriptPath, readCurrent)
  if (
    current?.ctimeNs !== directory.ctimeNs ||
    !currentMark ||
    !sameInode(mark, currentMark) ||
    currentMark.ctimeNs !== mark.ctimeNs ||
    (script
      ? !currentScript ||
        !sameInode(script, currentScript) ||
        currentScript.ctimeNs !== script.ctimeNs
      : currentScript !== undefined) ||
    !unchangedDirectory()
  ) {
    return
  }
  if (script) {
    unlinkSync(scriptPath)
  }
  if (unchangedDirectory()) {
    unlinkSync(markerPath)
  }
  if (unchangedDirectory()) {
    rmdirSync(path)
  }
}

function warnRunnerCleanup(error: unknown): void {
  if (!['ENOENT', 'ENOTDIR', 'ENOTEMPTY'].includes(getErrorCode(error) ?? '')) {
    console.warn('[folder-workspace] setup runner cleanup failed:', error)
  }
}

export async function sweepAbandonedFolderSetupRunners(): Promise<void> {
  const beforeNs = BigInt(Date.now()) * 1_000_000n
  try {
    const root = await readRunnerRoot()
    if (!root) {
      return
    }
    for (const entry of await readdir(root.path, { withFileTypes: true })) {
      const pid = Number(entry.isDirectory() ? RUNNER_NAME.exec(entry.name)?.[1] : undefined)
      if (Number.isSafeInteger(pid) && pid !== process.pid) {
        await discardRunnerRecord(root, entry.name, { pid, beforeNs }).catch(warnRunnerCleanup)
      }
    }
  } catch (error) {
    warnRunnerCleanup(error)
  }
}

export async function removeFolderWorkspaceSetupRunner(workspaceId: string): Promise<void> {
  const runner = runnerDirectories.get(workspaceId)
  if (runner) {
    runnerDirectories.delete(workspaceId)
    await discardRunnerRecord(runner.root, runner.name, runner).catch(warnRunnerCleanup)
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
  const runnerRoot = await readRunnerRoot()
  if (!runnerRoot) {
    throw new Error('Folder setup runner temporary root is not a directory')
  }
  const path = await mkdtemp(join(runnerRoot.path, `${RUNNER_PREFIX}${process.pid}-`))
  const name = basename(path)
  const directory = await lstat(path, { bigint: true })
  const runnerScriptPath = join(path, RUNNER_SCRIPT)
  const scriptFile = await open(runnerScriptPath, 'wx', 0o600)
  let record: RunnerRecord | undefined
  try {
    try {
      const script = await scriptFile.stat({ bigint: true })
      const marker = `${runnerMarkerPrefix(name, directory)}${script.dev}-${script.ino}`
      await writeFile(join(path, marker), '', { mode: 0o600, flag: 'wx' })
      record = { root: runnerRoot, name, marker }
      const runner = buildPosixRunnerScript(command)
      const cleanup = `command rm -f -- "$0" "\${0%/*}/${marker}"; command rmdir -- "\${0%/*}"`
      await scriptFile.writeFile(runner.replace('set -e\n', `${cleanup}\nset -e\n`))
    } finally {
      await scriptFile.close()
    }
  } catch (error) {
    if (record) {
      await discardRunnerRecord(record.root, name, record).catch(warnRunnerCleanup)
    }
    throw error
  }
  runnerDirectories.set(workspace.id, record)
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
  allowFailure?: boolean,
  assertCurrent?: () => void | Promise<void>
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
  await assertCurrent?.()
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
