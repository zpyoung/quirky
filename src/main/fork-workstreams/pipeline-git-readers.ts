import { spawnProcess } from '@quirky/process-host'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import {
  evaluateSkipConditionResult,
  type SkipConditionFacts
} from '../../shared/fork-workstreams/pipeline-stage-rules'
import type {
  PeerMemberState,
  PipelineStage
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { gitExecFileAsync } from '../git/runner'
import type { ResolvedLocalWorkspace } from './pipeline-gate-runner'

const SKIP_SHELL_TIMEOUT_MS = 30_000
const EMPTY_TREE_STATUS_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const REMOTE_FINGERPRINT_RE = /^[^:]+:([0-9a-f]{64})$/

export function isLocalHostId(hostId: string, ownerHostId: string): boolean {
  return hostId === LOCAL_EXECUTION_HOST_ID || hostId === ownerHostId
}

export function isRemoteTreeFingerprintDirty(treeFingerprint: string): boolean {
  const match = REMOTE_FINGERPRINT_RE.exec(treeFingerprint)
  return match !== null && match[1] !== EMPTY_TREE_STATUS_SHA256
}

export function extractHeadFromFingerprint(fingerprint: string | undefined): string | null {
  if (!fingerprint) {
    return null
  }
  const colonMatch = /^([^:]+):[0-9a-f]{64}$/.exec(fingerprint)
  if (colonMatch) {
    return colonMatch[1] === 'unborn' ? null : colonMatch[1]!
  }
  const pipeIndex = fingerprint.indexOf('|')
  if (pipeIndex > 0) {
    const head = fingerprint.slice(0, pipeIndex)
    return head === 'unborn' ? null : head
  }
  return null
}

export async function defaultFileExists(absPath: string): Promise<boolean> {
  try {
    await stat(absPath)
    return true
  } catch {
    return false
  }
}

export async function defaultReadGitHead(directory: string): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(['rev-parse', 'HEAD'], { cwd: directory })
    return stdout.trim() || null
  } catch {
    return null
  }
}

export async function defaultReadTreeFingerprint(directory: string): Promise<string | null> {
  try {
    const [{ stdout: statusOut }, head] = await Promise.all([
      gitExecFileAsync(['status', '--porcelain=v1', '--untracked-files=all'], { cwd: directory }),
      defaultReadGitHead(directory)
    ])
    const statusHash = createHash('sha256').update(statusOut, 'utf8').digest('hex')
    return `${head ?? 'unborn'}:${statusHash}`
  } catch {
    return null
  }
}

export async function defaultReadGitDirty(directory: string): Promise<boolean | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['status', '--porcelain=v1', '--untracked-files=all'],
      { cwd: directory }
    )
    return stdout.trim().length > 0
  } catch {
    return null
  }
}

export async function defaultReadGitDiffNumstat(
  directory: string,
  base: string
): Promise<number | null> {
  try {
    const { stdout } = await gitExecFileAsync(['diff', '--numstat', `${base}...HEAD`], {
      cwd: directory
    })
    let total = 0
    for (const line of stdout.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) {
        continue
      }
      const [addedRaw, deletedRaw] = trimmed.split('\t')
      const added = Number(addedRaw)
      const deleted = Number(deletedRaw)
      if (Number.isFinite(added)) {
        total += added
      }
      if (Number.isFinite(deleted)) {
        total += deleted
      }
    }
    return total
  } catch {
    return null
  }
}

export async function defaultReadGitChangedFiles(
  directory: string,
  base: string
): Promise<string[] | null> {
  try {
    const { stdout } = await gitExecFileAsync(['diff', '--name-only', `${base}...HEAD`], {
      cwd: directory
    })
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  } catch {
    return null
  }
}

export function defaultRunShellSkipCondition(args: {
  cwd: string
  command: string
  localMemberPaths: readonly string[]
  timeoutMs: number
}): Promise<number | null> {
  const { promise, resolve: finish } = Promise.withResolvers<number | null>()
  let settled = false
  const child = spawnProcess({
    program: '/bin/sh',
    args: ['-c', args.command],
    cwd: args.cwd,
    detached: true,
    env: {
      ...process.env,
      QUIRKY_PIPELINE_MEMBERS: args.localMemberPaths.join('\n')
    }
  })
  const timer = setTimeout(() => {
    if (settled) {
      return
    }
    settled = true
    if (child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }
    finish(null)
  }, args.timeoutMs)

  child.on('error', () => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timer)
    finish(null)
  })
  child.on('close', (code) => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timer)
    finish(typeof code === 'number' ? code : null)
  })
  return promise
}

export type SkipCheckPorts = {
  resolveLocalWorkspace: (
    workspaceKey: string
  ) => Promise<ResolvedLocalWorkspace | null> | ResolvedLocalWorkspace | null
  readGitDiffNumstat: (directory: string, base: string) => Promise<number | null>
  readGitChangedFiles: (directory: string, base: string) => Promise<string[] | null>
  runShellSkipCondition: (args: {
    cwd: string
    command: string
    localMemberPaths: readonly string[]
    timeoutMs: number
  }) => Promise<number | null>
  readPeerMemberState?: (
    hostId: string,
    workspaceKey: string,
    base?: string
  ) => Promise<PeerMemberState | null>
}

export async function evaluateStageSkipConditions(
  workstream: Workstream,
  stage: PipelineStage,
  ports: SkipCheckPorts
): Promise<{ met: boolean; reason: string } | null> {
  if (stage.required || stage.skipConditions.length === 0) {
    return null
  }

  let hasAnyFolder = false
  let hasAnyGit = false
  const localGitPaths: string[] = []
  const localMemberPaths: string[] = []
  const remoteGitMembers: Member[] = []

  for (const member of workstream.members) {
    if (isLocalHostId(member.hostId, workstream.ownerHostId)) {
      const resolved = await ports.resolveLocalWorkspace(member.workspaceKey)
      if (!resolved) {
        continue
      }
      localMemberPaths.push(resolved.path)
      if (resolved.kind === 'folder') {
        hasAnyFolder = true
      } else {
        hasAnyGit = true
        localGitPaths.push(resolved.path)
      }
    } else if (member.workspaceKey.startsWith('folder:')) {
      hasAnyFolder = true
    } else {
      hasAnyGit = true
      remoteGitMembers.push(member)
    }
  }

  const hasFolderOnly = hasAnyFolder && !hasAnyGit
  let diffLinesCache: number | null | undefined
  let changedFilesCache: string[] | null | undefined

  const getDiffLines = async (): Promise<number | null> => {
    if (diffLinesCache !== undefined) {
      return diffLinesCache
    }
    if (hasFolderOnly || !hasAnyGit) {
      diffLinesCache = null
      return null
    }
    let total = 0
    for (const path of localGitPaths) {
      const count = await ports.readGitDiffNumstat(path, workstream.branchBase)
      if (count === null) {
        diffLinesCache = null
        return null
      }
      total += count
    }
    for (const member of remoteGitMembers) {
      if (!ports.readPeerMemberState) {
        diffLinesCache = null
        return null
      }
      const state = await ports
        .readPeerMemberState(member.hostId, member.workspaceKey, workstream.branchBase)
        .catch(() => null)
      if (!state || state.diffLines === null) {
        diffLinesCache = null
        return null
      }
      total += state.diffLines
    }
    diffLinesCache = total
    return total
  }

  const getChangedFiles = async (): Promise<string[] | null> => {
    if (changedFilesCache !== undefined) {
      return changedFilesCache
    }
    if (hasFolderOnly || !hasAnyGit || remoteGitMembers.length > 0) {
      changedFilesCache = null
      return null
    }
    const files: string[] = []
    for (const path of localGitPaths) {
      const memberFiles = await ports.readGitChangedFiles(path, workstream.branchBase)
      if (memberFiles === null) {
        changedFilesCache = null
        return null
      }
      files.push(...memberFiles)
    }
    changedFilesCache = files
    return files
  }

  for (const condition of stage.skipConditions) {
    const facts: SkipConditionFacts = {
      diffLines: condition.kind === 'diff-lines-lt' ? await getDiffLines() : null,
      changedFiles: condition.kind === 'changed-files-match' ? await getChangedFiles() : null,
      hasFolderOnly,
      hasAnyFolder,
      shellExitCode:
        condition.kind === 'shell'
          ? await ports.runShellSkipCondition({
              cwd: workstream.home.folderPath,
              command: condition.command,
              localMemberPaths,
              timeoutMs: SKIP_SHELL_TIMEOUT_MS
            })
          : undefined
    }
    const result = evaluateSkipConditionResult(condition, facts)
    if (result.met) {
      return result
    }
  }

  return null
}
