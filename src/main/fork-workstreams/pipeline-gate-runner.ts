import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { stripAnsiEscapeSequences } from '../../shared/ansi-escape-sequences'
import { LOCAL_EXECUTION_HOST_ID, parseExecutionHostId } from '../../shared/execution-host'
import { WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY } from '../../shared/fork-workstreams/pipeline-capability'
import { memberGateCheckResultSchema } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  EvidenceGateCheck,
  GateRunIntent,
  MemberGateCheckResult,
  PeerGateCheckSpec,
  PeerMemberState,
  PeerReadMemberStateParams,
  PeerRunGateCheckParams,
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { HostedReviewInfo } from '../../shared/hosted-review'
import {
  projectStructuredAgentSessionStatus,
  type StructuredAgentSessionProjectedStatus
} from '../../shared/structured-agent-session-projection'
import { isSameWorkspaceId, parseWorkspaceKey } from '../../shared/workspace-scope'
import { parsePorcelainV1Records, type PorcelainV1Record } from '../git/porcelain-v1-records'
import { gitExecFileAsync } from '../git/runner'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import {
  LockedTestTooLargeError,
  MAX_LOCKED_TEST_BYTES,
  PipelineLockedTests,
  sha256Hex
} from './pipeline-locked-tests'
import { classifyTestRunnerOutcome } from './pipeline-test-outcome'
import { fileErrorCode } from './workstream-folder'
import type { RollupAgentRow } from './workstream-rollup-port'

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const MAX_CAPTURED_OUTPUT_CHARS = 512 * 1024
const TAIL_LINES = 8
const TAIL_CHARS = 800
const PEER_CAPABILITY_TIMEOUT_MS = 15_000
const LINKABLE_DEPENDENCY_DIR_NAMES: Record<string, true> = {
  node_modules: true,
  '.venv': true,
  venv: true
}
const FORBIDDEN_BUILD_OUTPUT_NAMES: Record<string, true> = {
  dist: true,
  build: true,
  target: true,
  '.turbo': true,
  '.next': true
}

const peerGateIntentSchema = z.object({
  workspaceKey: z.string(),
  memberPath: z.string(),
  startedAt: z.string(),
  tempWorktrees: z.array(z.object({ memberKey: z.string(), path: z.string() })),
  overlay: z.object({ memberKey: z.string(), path: z.string() }).nullable()
})

type PeerGateIntentRecord = z.infer<typeof peerGateIntentSchema>

export type ResolvedLocalWorkspace =
  | { kind: 'git'; path: string; repoId: string; branch: string | null }
  | { kind: 'folder'; path: string }

export type PeerGateHostPort = {
  hasCapability?: (environmentId: string, capability: string) => Promise<boolean>
  callPeer: (
    environmentId: string,
    method: string,
    params: unknown,
    timeoutMs: number
  ) => Promise<unknown>
}

export type PipelineGateRunnerDeps = {
  userDataDir: string
  lockedTests?: PipelineLockedTests
  lease?: MemberGateLease
  resolveLocalWorkspace: (
    workspaceKey: string
  ) => Promise<ResolvedLocalWorkspace | null> | ResolvedLocalWorkspace | null
  readAgentRows: () => readonly RollupAgentRow[] | Promise<readonly RollupAgentRow[]>
  listStructuredSessionStatuses?: (
    workspaceKey: string
  ) =>
    | readonly StructuredAgentSessionProjectedStatus[]
    | Promise<readonly StructuredAgentSessionProjectedStatus[]>
  turnsStartedIn?: (workspaceKey: string) => number
  getHostedReviewForBranch: (args: {
    repoSelector: string
    branch: string
    force?: boolean
  }) => Promise<HostedReviewInfo | null>
  peer?: PeerGateHostPort
  now?: () => Date
  tempRootDir?: string
}

export type RunGateArgs = {
  workstream: Workstream
  stage: PipelineStage
  stageRun: StageRunState
  members: readonly Member[]
  pipelineRunId?: string
  persistGateIntent?: (intent: GateRunIntent | null) => Promise<void>
}

export class MemberGateLease {
  private readonly held = new Set<string>()

  isHeld(workspaceKey: string): boolean {
    return this.held.has(workspaceKey)
  }

  tryAcquire(workspaceKey: string): (() => void) | null {
    if (this.held.has(workspaceKey)) {
      return null
    }
    this.held.add(workspaceKey)
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      this.held.delete(workspaceKey)
    }
  }
}

export function createLocalWorkspaceResolver(runtime: {
  showManagedWorktree: (
    selector: string
  ) => Promise<{ path: string; repoId: string; branch: string | null }>
  listFolderWorkspaces: () => readonly { id: string; folderPath: string }[]
}): PipelineGateRunnerDeps['resolveLocalWorkspace'] {
  return async (workspaceKey) => {
    const scope = parseWorkspaceKey(workspaceKey)
    if (!scope) {
      return null
    }
    if (scope.type === 'folder') {
      const folder = runtime
        .listFolderWorkspaces()
        .find((entry) => entry.id === scope.folderWorkspaceId)
      return folder ? { kind: 'folder', path: folder.folderPath } : null
    }
    try {
      const worktree = await runtime.showManagedWorktree(`id:${scope.worktreeId}`)
      return {
        kind: 'git',
        path: worktree.path,
        repoId: worktree.repoId,
        branch: worktree.branch || null
      }
    } catch {
      return null
    }
  }
}

export function createStructuredSessionStatusReader(
  getHost: () => StructuredAgentSessionHost | null = getStructuredAgentSessionHost
): NonNullable<PipelineGateRunnerDeps['listStructuredSessionStatuses']> {
  return async (workspaceKey) => {
    const host = getHost()
    const scope = parseWorkspaceKey(workspaceKey)
    if (!host || !scope) {
      return []
    }
    const records = host.deps.store.listRecords().filter((record) => {
      if (record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
        return false
      }
      if (scope.type === 'folder') {
        return (
          record.location.workspaceKind === 'folder' &&
          isSameWorkspaceId(record.location.workspaceId, scope.folderWorkspaceId)
        )
      }
      return (
        record.location.workspaceKind !== 'folder' &&
        record.location.workspaceId === scope.worktreeId
      )
    })

    const statuses: StructuredAgentSessionProjectedStatus[] = []
    for (const record of records) {
      try {
        const snapshot = await host.journalSnapshot(record.sessionId)
        statuses.push(
          projectStructuredAgentSessionStatus(
            snapshot.items,
            snapshot.submissions,
            record.lease.runtimeFence
          )
        )
      } catch {
        // Ignore sessions whose journal could not be opened.
      }
    }
    return statuses
  }
}

function createUlid(nowMs: number = Date.now()): string {
  let time = ''
  let remaining = nowMs
  for (let index = 0; index < 10; index += 1) {
    time = CROCKFORD.charAt(remaining % 32) + time
    remaining = Math.floor(remaining / 32)
  }
  const random = Array.from(randomBytes(16), (byte) => CROCKFORD.charAt(byte % 32)).join('')
  return `${time}${random}`
}

function canonicalWorkspaceId(value: string): string {
  const scope = parseWorkspaceKey(value)
  if (scope?.type === 'folder') {
    return `folder:${scope.folderWorkspaceId}`
  }
  return scope?.type === 'worktree' ? scope.worktreeId : value
}

function formatOutputTail(output: string): string | null {
  const trimmed = stripAnsiEscapeSequences(output).trimEnd()
  if (!trimmed) {
    return null
  }
  const tail = trimmed.split(/\r?\n/).slice(-TAIL_LINES).join('\n')
  return tail.length > TAIL_CHARS ? tail.slice(-TAIL_CHARS) : tail
}

function appendCappedTail(existing: string, chunk: string): string {
  const combined = existing + chunk
  return combined.length > MAX_CAPTURED_OUTPUT_CHARS
    ? combined.slice(-MAX_CAPTURED_OUTPUT_CHARS)
    : combined
}

type ShellCommandOutcome = {
  exitCode: number | null
  timedOut: boolean
  spawnError: boolean
  output: string
}

function killProcessGroup(child: ChildProcess): ReturnType<typeof setTimeout> | null {
  const pid = child.pid
  if (!pid) {
    child.kill()
    return null
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    child.kill()
  }
  const forceKill = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      // Process group already exited.
    }
  }, 2000)
  forceKill.unref?.()
  return forceKill
}

async function runShellCommand(
  command: string,
  cwd: string,
  timeoutSeconds: number
): Promise<ShellCommandOutcome> {
  const { promise, resolve: finish } = Promise.withResolvers<ShellCommandOutcome>()
  let output = ''
  let timedOut = false
  let settled = false
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null
  let forceKillTimer: ReturnType<typeof setTimeout> | null = null

  const child = spawn(command, {
    cwd,
    shell: true,
    detached: true,
    env: process.env
  })

  const settle = (exitCode: number | null, spawnError: boolean): void => {
    if (settled) {
      return
    }
    settled = true
    if (timeoutTimer) {
      clearTimeout(timeoutTimer)
      timeoutTimer = null
    }
    if (forceKillTimer) {
      clearTimeout(forceKillTimer)
      forceKillTimer = null
    }
    finish({ exitCode, timedOut, spawnError, output })
  }

  timeoutTimer = setTimeout(() => {
    timedOut = true
    forceKillTimer = killProcessGroup(child)
  }, timeoutSeconds * 1000)

  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    output = appendCappedTail(output, chunk)
  })
  child.stderr?.on('data', (chunk: string) => {
    output = appendCappedTail(output, chunk)
  })
  child.on('error', () => {
    settle(null, true)
  })
  child.on('close', (code) => {
    settle(timedOut || typeof code !== 'number' ? null : code, false)
  })

  return promise
}

async function resolveMemberRelativeFile(
  memberPath: string,
  filePath: string
): Promise<{
  absPath: string
  gitRelPath: string
} | null> {
  if (!filePath || isAbsolute(filePath)) {
    return null
  }
  const resolvedRoot = resolve(memberPath)
  const absPath = resolve(resolvedRoot, filePath)
  const rel = relative(resolvedRoot, absPath)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return null
  }

  let realRoot: string
  try {
    realRoot = await realpath(resolvedRoot)
  } catch {
    return null
  }

  const segments = rel.split(sep)
  let current = realRoot
  let deepestExisting = realRoot
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!
    current = join(current, segment)
    try {
      const stats = await lstat(current)
      if (stats.isSymbolicLink()) {
        return null
      }
      if (index < segments.length - 1 && !stats.isDirectory()) {
        return null
      }
      deepestExisting = current
    } catch (error) {
      if (fileErrorCode(error) === 'ENOENT') {
        break
      }
      return null
    }
  }

  try {
    const realExisting = await realpath(deepestExisting)
    const relFromRealRoot = relative(realRoot, realExisting)
    if (
      relFromRealRoot === '..' ||
      relFromRealRoot.startsWith(`..${sep}`) ||
      isAbsolute(relFromRealRoot)
    ) {
      return null
    }
  } catch {
    return null
  }

  return { absPath: join(realRoot, rel), gitRelPath: rel.split(sep).join('/') }
}

async function readHeadOid(cwd: string): Promise<string> {
  try {
    const { stdout } = await gitExecFileAsync(['rev-parse', 'HEAD'], { cwd })
    return stdout.trim()
  } catch {
    return 'unborn'
  }
}

async function readGitPorcelainRecords(cwd: string): Promise<PorcelainV1Record[]> {
  const { stdout } = await gitExecFileAsync(
    ['status', '--porcelain=v1', '--untracked-files=all', '-z'],
    { cwd }
  )
  return parsePorcelainV1Records(stdout)
}

async function readGitFileAtHead(cwd: string, gitRelPath: string): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(['show', `HEAD:${gitRelPath}`], { cwd })
    return stdout
  } catch {
    return null
  }
}

async function readUtf8NoFollow(absPath: string): Promise<string> {
  const handle = await open(absPath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    return await handle.readFile('utf8')
  } finally {
    await handle.close()
  }
}

async function writeUtf8NoFollow(absPath: string, content: string): Promise<void> {
  const handle = await open(
    absPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    0o644
  )
  try {
    await handle.writeFile(content, 'utf8')
  } finally {
    await handle.close()
  }
}

async function restoreOverlayFile(memberPath: string, filePath: string): Promise<boolean> {
  const resolved = await resolveMemberRelativeFile(memberPath, filePath)
  if (!resolved) {
    return false
  }
  const inHead = await gitExecFileAsync(['cat-file', '-e', `HEAD:${resolved.gitRelPath}`], {
    cwd: memberPath
  })
    .then(() => true)
    .catch(() => false)
  await (inHead
    ? gitExecFileAsync(['checkout', 'HEAD', '--', resolved.gitRelPath], { cwd: memberPath })
    : rm(resolved.absPath, { force: true }))
  return true
}

async function removeTempWorktree(memberPath: string, worktreePath: string): Promise<void> {
  try {
    await gitExecFileAsync(['worktree', 'remove', '--force', worktreePath], { cwd: memberPath })
  } catch {
    await rm(worktreePath, { recursive: true, force: true }).catch(() => undefined)
    await gitExecFileAsync(['worktree', 'prune'], { cwd: memberPath }).catch(() => undefined)
  }
}

async function linkIgnoredDependencyDirs(memberPath: string, tempWorktreePath: string): Promise<void> {
  const { stdout } = await gitExecFileAsync(
    ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'],
    { cwd: memberPath }
  )
  const rawDirs = stdout
    .split(/\r?\n/)
    .map((line) => line.replace(/\/+$/, ''))
    .filter((line) => line.length > 0)

  for (const relDir of rawDirs) {
    const segments = relDir.split('/')
    const leaf = segments.at(-1)
    if (!leaf || !Object.hasOwn(LINKABLE_DEPENDENCY_DIR_NAMES, leaf)) {
      continue
    }
    if (segments.some((segment) => Object.hasOwn(FORBIDDEN_BUILD_OUTPUT_NAMES, segment))) {
      continue
    }
    const sourcePath = join(memberPath, relDir)
    const targetPath = join(tempWorktreePath, relDir)
    const alreadyExists = await lstat(targetPath)
      .then(() => true)
      .catch(() => false)
    if (alreadyExists) {
      continue
    }
    await mkdir(dirname(targetPath), { recursive: true })
    await symlink(sourcePath, targetPath, 'dir')
  }
}

async function writeJsonAtomic(targetPath: string, value: unknown): Promise<void> {
  const dir = dirname(targetPath)
  await mkdir(dir, { recursive: true })
  const tmpPath = join(dir, `.tmp-${createUlid()}.json`)
  try {
    await writeFile(tmpPath, JSON.stringify(value, null, 2), 'utf8')
    await rename(tmpPath, targetPath)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined)
    throw error
  }
}

async function readFolderTreeFingerprint(folderPath: string): Promise<string> {
  const entries: string[] = []
  const walk = async (dir: string): Promise<void> => {
    const dirents = await readdir(dir, { withFileTypes: true })
    dirents.sort((a, b) => a.name.localeCompare(b.name))
    for (const dirent of dirents) {
      if (dirent.name === '.git') {
        continue
      }
      const fullPath = join(dir, dirent.name)
      const rel = relative(folderPath, fullPath)
      if (dirent.isDirectory()) {
        await walk(fullPath)
      } else if (dirent.isFile()) {
        const info = await lstat(fullPath)
        entries.push(`${rel}:${info.size}:${info.mtimeMs}`)
      }
    }
  }
  await walk(folderPath).catch(() => undefined)
  return createHash('sha256').update(entries.join('\n'), 'utf8').digest('hex')
}

async function countDiffLines(cwd: string, base: string): Promise<number | null> {
  try {
    const { stdout } = await gitExecFileAsync(['diff', '--numstat', `${base}...HEAD`], { cwd })
    let total = 0
    for (const line of stdout.split(/\r?\n/)) {
      if (!line) {
        continue
      }
      const [addedRaw, deletedRaw] = line.split('\t')
      const added = Number.parseInt(addedRaw ?? '', 10)
      const deleted = Number.parseInt(deletedRaw ?? '', 10)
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

function isErrorWithReason(error: unknown, reason: string): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  return 'reason' in error && error.reason === reason
}

function isErrorWithCode(error: unknown, code: string): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  return 'code' in error && error.code === code
}

type CycleParams = {
  workstreamId: string | null
  memberKey: string
  hostId: string
  workspace: ResolvedLocalWorkspace
  check: EvidenceGateCheck
  command?: string
  testFilePath?: string
  timeoutSeconds: number
  failedTestPattern?: string
  startingCommit?: string
  locked?: { contentsUtf8: string; contentsSha256: string }
  checkWrittenPaths: { path: string; sha256: string }[]
  priorStatus?: StageRunState['status']
  persistGateIntent?: (intent: GateRunIntent | null) => Promise<void>
}

export class PipelineGateRunner {
  readonly lease: MemberGateLease
  private readonly lockedTests: PipelineLockedTests
  private readonly now: () => Date

  constructor(private readonly deps: PipelineGateRunnerDeps) {
    this.lease = deps.lease ?? new MemberGateLease()
    this.lockedTests = deps.lockedTests ?? new PipelineLockedTests(deps.userDataDir)
    this.now = deps.now ?? (() => new Date())
  }

  async runGate(args: RunGateArgs): Promise<MemberGateCheckResult[]> {
    const { workstream, stage, stageRun, members } = args
    if (stage.gate.kind !== 'evidence') {
      return []
    }
    const gate = stage.gate
    const pipelineRunId = args.pipelineRunId ?? workstream.pipelineRun?.id ?? null
    const results: MemberGateCheckResult[] = []

    for (const member of members) {
      if (member.hostId !== LOCAL_EXECUTION_HOST_ID) {
        results.push(
          await this.runRemoteMemberGate({
            workstreamId: workstream.id,
            pipelineRunId,
            stageId: stage.id,
            stageRun,
            gate,
            member
          })
        )
        continue
      }

      const workspace = await this.deps.resolveLocalWorkspace(member.workspaceKey)
      if (!workspace) {
        results.push({
          memberKey: member.workspaceKey,
          hostId: member.hostId,
          status: 'check-error',
          summary: `Workspace ${member.workspaceKey} was not found on this host.`,
          outputTail: null
        })
        continue
      }

      const resolvedSpec = await this.resolveLocalCheckSpec({
        workstream,
        pipelineRunId,
        stageRun,
        gate,
        member,
        workspaceKind: workspace.kind
      })
      if (!resolvedSpec.ok) {
        results.push(resolvedSpec.result)
        continue
      }

      const cycleResult = await this.runLocalCycle({
        workstreamId: workstream.id,
        memberKey: member.workspaceKey,
        hostId: member.hostId,
        workspace,
        check: gate.check,
        command: resolvedSpec.command,
        testFilePath: resolvedSpec.testFilePath,
        timeoutSeconds: gate.timeoutSeconds,
        failedTestPattern: gate.failedTestPattern,
        startingCommit: stageRun.startingCommitByMember[member.workspaceKey],
        locked: resolvedSpec.locked,
        checkWrittenPaths: stageRun.checkWrittenPaths[member.workspaceKey] ?? [],
        priorStatus: stageRun.status,
        persistGateIntent: args.persistGateIntent
      })

      if (
        cycleResult.status === 'passed' &&
        gate.check === 'test-fails-now' &&
        cycleResult.lockedContents
      ) {
        if (!pipelineRunId) {
          results.push({
            memberKey: member.workspaceKey,
            hostId: member.hostId,
            status: 'check-error',
            summary: 'Missing pipelineRunId for locked reproduction test storage.',
            outputTail: cycleResult.outputTail
          })
          continue
        }
        try {
          await this.lockedTests.save({
            workstreamId: workstream.id,
            pipelineRunId,
            stageId: stage.id,
            utf8: cycleResult.lockedContents.utf8
          })
        } catch (error) {
          if (error instanceof LockedTestTooLargeError) {
            results.push({
              memberKey: member.workspaceKey,
              hostId: member.hostId,
              status: 'check-error',
              reason: 'test-too-large',
              summary: error.message,
              outputTail: cycleResult.outputTail
            })
            continue
          }
          throw error
        }
      }

      const { lockedContents: _stripped, ...persistedResult } = cycleResult
      results.push(persistedResult)
    }

    return results
  }

  async executeLocalCheck(params: PeerRunGateCheckParams): Promise<MemberGateCheckResult> {
    const workspace = await this.deps.resolveLocalWorkspace(params.workspaceKey)
    if (!workspace) {
      throw new PublicRpcError(
        'not_found',
        'workspace_not_found',
        [],
        undefined,
        `Unknown workspace: ${params.workspaceKey}`
      )
    }
    return this.runLocalCycle({
      workstreamId: null,
      memberKey: params.workspaceKey,
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspace,
      check: params.check.check,
      command: params.check.command,
      testFilePath: params.check.testFilePath,
      timeoutSeconds: params.check.timeoutSeconds,
      failedTestPattern: params.check.failedTestPattern,
      startingCommit: params.check.startingCommit,
      locked: params.check.locked,
      checkWrittenPaths: params.check.checkWrittenPaths
    })
  }

  async readLocalMemberState(params: PeerReadMemberStateParams): Promise<PeerMemberState> {
    const workspace = await this.deps.resolveLocalWorkspace(params.workspaceKey)
    if (!workspace) {
      throw new PublicRpcError(
        'not_found',
        'workspace_not_found',
        [],
        undefined,
        `Unknown workspace: ${params.workspaceKey}`
      )
    }
    if (workspace.kind === 'folder') {
      return {
        head: '',
        treeFingerprint: await readFolderTreeFingerprint(workspace.path),
        diffLines: null
      }
    }
    const head = await readHeadOid(workspace.path)
    const { stdout: statusOut } = await gitExecFileAsync(
      ['status', '--porcelain=v1', '--untracked-files=all'],
      { cwd: workspace.path }
    )
    const statusHash = createHash('sha256').update(statusOut, 'utf8').digest('hex')
    const diffLines = params.base ? await countDiffLines(workspace.path, params.base) : null
    return {
      head,
      treeFingerprint: `${head}:${statusHash}`,
      diffLines
    }
  }

  async reconcilePeerGateRuns(): Promise<void> {
    const dir = this.peerGateRunsDir()
    let files: string[]
    try {
      files = await readdir(dir)
    } catch (error) {
      if (fileErrorCode(error) === 'ENOENT') {
        return
      }
      throw error
    }

    for (const file of files) {
      if (!file.endsWith('.json') || file.startsWith('.')) {
        continue
      }
      const intentPath = join(dir, file)
      let parsedIntent: PeerGateIntentRecord | null = null
      try {
        const raw = await readFile(intentPath, 'utf8')
        const parsed = peerGateIntentSchema.safeParse(JSON.parse(raw))
        if (parsed.success) {
          parsedIntent = parsed.data
        }
      } catch {
        // Corrupt or unreadable intent file is removed so startup proceeds.
      }

      if (!parsedIntent) {
        await rm(intentPath, { force: true }).catch(() => undefined)
        continue
      }

      let overlayRestored = true
      if (parsedIntent.overlay) {
        try {
          overlayRestored = await restoreOverlayFile(
            parsedIntent.memberPath,
            parsedIntent.overlay.path
          )
          if (!overlayRestored) {
            console.warn(
              `[pipelines] Failed to restore peer gate overlay for ${parsedIntent.workspaceKey}: workspace unavailable or path invalid.`
            )
          }
        } catch (error) {
          overlayRestored = false
          console.warn(
            `[pipelines] Failed to restore peer gate overlay for ${parsedIntent.workspaceKey}:`,
            error
          )
        }
      }

      for (const tempWorktree of parsedIntent.tempWorktrees) {
        await removeTempWorktree(parsedIntent.memberPath, tempWorktree.path)
      }
      if (parsedIntent.tempWorktrees.length > 0) {
        await gitExecFileAsync(['worktree', 'prune'], { cwd: parsedIntent.memberPath }).catch(
          () => undefined
        )
      }

      if (overlayRestored) {
        await rm(intentPath, { force: true }).catch(() => undefined)
      }
    }
  }

  private peerGateRunsDir(): string {
    return join(this.deps.userDataDir, 'workstream-pipelines', 'peer-gate-runs')
  }

  private peerIntentPathFor(workspaceKey: string): string {
    return join(this.peerGateRunsDir(), `${sha256Hex(workspaceKey)}.json`)
  }

  private tempWorktreePath(workstreamId: string | null, workspaceKey: string): string {
    const base = this.deps.tempRootDir ?? join(tmpdir(), 'quirky-pipeline-gates')
    const safeKey = workspaceKey.replace(/[^a-zA-Z0-9_-]/g, '_')
    return join(base, workstreamId ?? 'peer', `${safeKey}-${createUlid()}`)
  }

  private async resolveLocalCheckSpec(args: {
    workstream: Workstream
    pipelineRunId: string | null
    stageRun: StageRunState
    gate: Extract<PipelineStage['gate'], { kind: 'evidence' }>
    member: Member
    workspaceKind: ResolvedLocalWorkspace['kind']
  }): Promise<
    | {
        ok: true
        command?: string
        testFilePath?: string
        locked?: { contentsUtf8: string; contentsSha256: string }
      }
    | { ok: false; result: MemberGateCheckResult }
  > {
    const { workstream, pipelineRunId, stageRun, gate, member, workspaceKind } = args
    if (
      workspaceKind === 'folder' &&
      (gate.check === 'draft-pr-open' || gate.check === 'fails-at-base-passes-now')
    ) {
      return { ok: true }
    }
    if (gate.check === 'test-fails-now') {
      if (!stageRun.declaredTest) {
        return {
          ok: false,
          result: {
            memberKey: member.workspaceKey,
            hostId: member.hostId,
            status: 'failed',
            summary: 'No reproduction test was declared via stage handoff.',
            outputTail: null
          }
        }
      }
      return {
        ok: true,
        command: stageRun.declaredTest.command,
        testFilePath: stageRun.declaredTest.testFilePath
      }
    }

    if (gate.check === 'fails-at-base-passes-now') {
      if (stageRun.lockedTest) {
        if (!pipelineRunId) {
          return {
            ok: false,
            result: {
              memberKey: member.workspaceKey,
              hostId: member.hostId,
              status: 'check-error',
              reason: 'locked-test-corrupt',
              summary: 'Missing pipelineRunId for locked reproduction test lookup.',
              outputTail: null
            }
          }
        }
        const sourceStageId = this.findLockedTestStageId(workstream, stageRun)
        const verified = await this.lockedTests.readVerified({
          workstreamId: workstream.id,
          pipelineRunId,
          stageId: sourceStageId,
          expectedSha256: stageRun.lockedTest.contentsSha256
        })
        if (!verified.ok) {
          return {
            ok: false,
            result: {
              memberKey: member.workspaceKey,
              hostId: member.hostId,
              status: 'check-error',
              reason: 'locked-test-corrupt',
              summary: 'Locked reproduction test is missing or failed sha256 verification.',
              outputTail: null
            }
          }
        }
        return {
          ok: true,
          command: stageRun.lockedTest.command,
          testFilePath: stageRun.lockedTest.testFilePath,
          locked: {
            contentsUtf8: verified.utf8,
            contentsSha256: stageRun.lockedTest.contentsSha256
          }
        }
      }
      if (stageRun.declaredTest) {
        return {
          ok: true,
          command: stageRun.declaredTest.command,
          testFilePath: stageRun.declaredTest.testFilePath
        }
      }
      return {
        ok: false,
        result: {
          memberKey: member.workspaceKey,
          hostId: member.hostId,
          status: 'failed',
          summary: 'No locked or declared reproduction test is available.',
          outputTail: null
        }
      }
    }

    return { ok: true, command: gate.command }
  }

  private findLockedTestStageId(workstream: Workstream, stageRun: StageRunState): string {
    const targetSha = stageRun.lockedTest?.contentsSha256
    const stages = Object.values(workstream.pipelineRun?.stages ?? {})
    const match = stages.find(
      (candidate) =>
        candidate.stageId !== stageRun.stageId && candidate.lockedTest?.contentsSha256 === targetSha
    )
    return match?.stageId ?? stageRun.stageId
  }

  private async runRemoteMemberGate(args: {
    workstreamId: string
    pipelineRunId: string | null
    stageId: string
    stageRun: StageRunState
    gate: Extract<PipelineStage['gate'], { kind: 'evidence' }>
    member: Member
  }): Promise<MemberGateCheckResult> {
    const { workstreamId, pipelineRunId, stageId, stageRun, gate, member } = args
    const parsedHost = parseExecutionHostId(member.hostId)
    if (parsedHost?.kind !== 'runtime' || !this.deps.peer) {
      return {
        memberKey: member.workspaceKey,
        hostId: member.hostId,
        status: 'not-applicable',
        reason: 'remote-host-unsupported',
        summary: 'Remote host does not support pipeline gate checks.',
        outputTail: null
      }
    }

    const specResult = await this.buildPeerGateSpec({
      workstreamId,
      pipelineRunId,
      stageRun,
      gate,
      member
    })
    if (!specResult.ok) {
      return specResult.result
    }

    const environmentId = parsedHost.environmentId
    let supported: boolean
    try {
      if (this.deps.peer.hasCapability) {
        supported = await this.deps.peer.hasCapability(
          environmentId,
          WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY
        )
      } else {
        const statusRaw = await this.deps.peer.callPeer(
          environmentId,
          'status.get',
          undefined,
          PEER_CAPABILITY_TIMEOUT_MS
        )
        const caps =
          statusRaw && typeof statusRaw === 'object' && 'capabilities' in statusRaw
            ? statusRaw.capabilities
            : null
        supported = Array.isArray(caps) && caps.includes(WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY)
      }
    } catch (error) {
      return {
        memberKey: member.workspaceKey,
        hostId: member.hostId,
        status: 'check-error',
        reason: 'peer-unreachable',
        summary: `Peer host unreachable: ${error instanceof Error ? error.message : String(error)}`,
        outputTail: null
      }
    }

    if (!supported) {
      return {
        memberKey: member.workspaceKey,
        hostId: member.hostId,
        status: 'not-applicable',
        reason: 'remote-host-unsupported',
        summary: 'Remote host lacks workstream-pipelines-peer-gate.v1 capability.',
        outputTail: null
      }
    }

    const timeoutMs = 2 * gate.timeoutSeconds * 1000 + 60_000
    let peerResult: MemberGateCheckResult
    try {
      const raw = await this.deps.peer.callPeer(
        environmentId,
        'pipeline.runGateCheck',
        { workspaceKey: member.workspaceKey, check: specResult.spec },
        timeoutMs
      )
      peerResult = memberGateCheckResultSchema.parse(raw)
    } catch (error) {
      if (isErrorWithCode(error, 'method_not_found') || isErrorWithReason(error, 'method_not_found')) {
        return {
          memberKey: member.workspaceKey,
          hostId: member.hostId,
          status: 'not-applicable',
          reason: 'remote-host-unsupported',
          summary: 'Remote host does not implement pipeline.runGateCheck.',
          outputTail: null
        }
      }
      return {
        memberKey: member.workspaceKey,
        hostId: member.hostId,
        status: 'check-error',
        reason: 'peer-unreachable',
        summary: `Peer gate check failed: ${error instanceof Error ? error.message : String(error)}`,
        outputTail: null
      }
    }

    const normalized: MemberGateCheckResult = {
      ...peerResult,
      memberKey: member.workspaceKey,
      hostId: member.hostId
    }

    if (normalized.status === 'passed' && gate.check === 'test-fails-now' && normalized.lockedContents) {
      const byteLength = Buffer.byteLength(normalized.lockedContents.utf8, 'utf8')
      if (byteLength > MAX_LOCKED_TEST_BYTES) {
        return {
          memberKey: member.workspaceKey,
          hostId: member.hostId,
          status: 'check-error',
          reason: 'test-too-large',
          summary: `Locked test file exceeds ${MAX_LOCKED_TEST_BYTES} bytes.`,
          outputTail: normalized.outputTail
        }
      }
      if (sha256Hex(normalized.lockedContents.utf8) !== normalized.lockedContents.sha256) {
        return {
          memberKey: member.workspaceKey,
          hostId: member.hostId,
          status: 'check-error',
          reason: 'locked-test-corrupt',
          summary: 'Locked test payload sha256 mismatch from peer.',
          outputTail: normalized.outputTail
        }
      }
      if (!pipelineRunId) {
        return {
          memberKey: member.workspaceKey,
          hostId: member.hostId,
          status: 'check-error',
          summary: 'Missing pipelineRunId for locked reproduction test storage.',
          outputTail: normalized.outputTail
        }
      }
      await this.lockedTests.save({
        workstreamId,
        pipelineRunId,
        stageId,
        utf8: normalized.lockedContents.utf8
      })
    }

    const { lockedContents: _stripped, ...strippedResult } = normalized
    return strippedResult
  }

  private async buildPeerGateSpec(args: {
    workstreamId: string
    pipelineRunId: string | null
    stageRun: StageRunState
    gate: Extract<PipelineStage['gate'], { kind: 'evidence' }>
    member: Member
  }): Promise<
    { ok: true; spec: PeerGateCheckSpec } | { ok: false; result: MemberGateCheckResult }
  > {
    const { workstreamId, pipelineRunId, stageRun, gate, member } = args
    const checkWrittenPaths = stageRun.checkWrittenPaths[member.workspaceKey] ?? []

    if (gate.check === 'test-fails-now') {
      if (!stageRun.declaredTest) {
        return {
          ok: false,
          result: {
            memberKey: member.workspaceKey,
            hostId: member.hostId,
            status: 'failed',
            summary: 'No reproduction test was declared via stage handoff.',
            outputTail: null
          }
        }
      }
      return {
        ok: true,
        spec: {
          check: 'test-fails-now',
          command: stageRun.declaredTest.command,
          testFilePath: stageRun.declaredTest.testFilePath,
          timeoutSeconds: gate.timeoutSeconds,
          ...(gate.failedTestPattern !== undefined
            ? { failedTestPattern: gate.failedTestPattern }
            : {}),
          checkWrittenPaths
        }
      }
    }

    if (gate.check === 'fails-at-base-passes-now') {
      if (parseWorkspaceKey(member.workspaceKey)?.type === 'folder') {
        return {
          ok: true,
          spec: {
            check: 'fails-at-base-passes-now',
            timeoutSeconds: gate.timeoutSeconds,
            checkWrittenPaths
          }
        }
      }
      const startingCommit = stageRun.startingCommitByMember[member.workspaceKey]
      if (stageRun.lockedTest) {
        if (!pipelineRunId) {
          return {
            ok: false,
            result: {
              memberKey: member.workspaceKey,
              hostId: member.hostId,
              status: 'check-error',
              reason: 'locked-test-corrupt',
              summary: 'Missing pipelineRunId for locked reproduction test lookup.',
              outputTail: null
            }
          }
        }
        // Read locked test via a synthetic stage lookup; caller workstream isn't needed if stageId matches.
        const verified = await this.readLockedTestAcrossStages(
          workstreamId,
          pipelineRunId,
          stageRun.lockedTest.contentsSha256,
          stageRun.stageId
        )
        if (!verified.ok) {
          return {
            ok: false,
            result: {
              memberKey: member.workspaceKey,
              hostId: member.hostId,
              status: 'check-error',
              reason: 'locked-test-corrupt',
              summary: 'Locked reproduction test is missing or failed sha256 verification.',
              outputTail: null
            }
          }
        }
        return {
          ok: true,
          spec: {
            check: 'fails-at-base-passes-now',
            command: stageRun.lockedTest.command,
            testFilePath: stageRun.lockedTest.testFilePath,
            timeoutSeconds: gate.timeoutSeconds,
            ...(gate.failedTestPattern !== undefined
              ? { failedTestPattern: gate.failedTestPattern }
              : {}),
            ...(startingCommit !== undefined ? { startingCommit } : {}),
            locked: {
              contentsUtf8: verified.utf8,
              contentsSha256: stageRun.lockedTest.contentsSha256
            },
            checkWrittenPaths
          }
        }
      }
      if (stageRun.declaredTest) {
        return {
          ok: true,
          spec: {
            check: 'fails-at-base-passes-now',
            command: stageRun.declaredTest.command,
            testFilePath: stageRun.declaredTest.testFilePath,
            timeoutSeconds: gate.timeoutSeconds,
            ...(gate.failedTestPattern !== undefined
              ? { failedTestPattern: gate.failedTestPattern }
              : {}),
            ...(startingCommit !== undefined ? { startingCommit } : {}),
            checkWrittenPaths
          }
        }
      }
      return {
        ok: false,
        result: {
          memberKey: member.workspaceKey,
          hostId: member.hostId,
          status: 'failed',
          summary: 'No locked or declared reproduction test is available.',
          outputTail: null
        }
      }
    }

    return {
      ok: true,
      spec: {
        check: gate.check,
        ...(gate.command !== undefined ? { command: gate.command } : {}),
        timeoutSeconds: gate.timeoutSeconds,
        checkWrittenPaths
      }
    }
  }

  private async readLockedTestAcrossStages(
    workstreamId: string,
    pipelineRunId: string,
    expectedSha256: string,
    preferredStageId: string
  ): Promise<{ ok: true; utf8: string } | { ok: false; reason: 'locked-test-corrupt' }> {
    const direct = await this.lockedTests.readVerified({
      workstreamId,
      pipelineRunId,
      stageId: preferredStageId,
      expectedSha256
    })
    if (direct.ok) {
      return direct
    }
    const runDir = join(this.deps.userDataDir, 'workstream-pipelines', workstreamId, pipelineRunId)
    let names: string[]
    try {
      names = await readdir(runDir)
    } catch {
      return { ok: false, reason: 'locked-test-corrupt' }
    }
    for (const name of names) {
      if (!name.endsWith('.locked-test')) {
        continue
      }
      const stageId = name.slice(0, -'.locked-test'.length)
      const candidate = await this.lockedTests.readVerified({
        workstreamId,
        pipelineRunId,
        stageId,
        expectedSha256
      })
      if (candidate.ok) {
        return candidate
      }
    }
    return { ok: false, reason: 'locked-test-corrupt' }
  }

  async isMemberBusy(workspaceKey: string): Promise<boolean> {
    const targetCanonical = canonicalWorkspaceId(workspaceKey)
    const rows = await this.deps.readAgentRows()
    const busyRow = rows.some(
      (row) =>
        row.workspaceId !== null &&
        canonicalWorkspaceId(row.workspaceId) === targetCanonical &&
        (row.phase === 'working' || row.phase === 'needs-you')
    )
    if (busyRow) {
      return true
    }

    if (this.deps.listStructuredSessionStatuses) {
      const statuses = await this.deps.listStructuredSessionStatuses(workspaceKey)
      if (statuses.some((status) => status === 'working' || status === 'attention')) {
        return true
      }
    }
    return false
  }

  private async runLocalCycle(params: CycleParams): Promise<MemberGateCheckResult> {
    const release = this.lease.tryAcquire(params.memberKey)
    if (!release) {
      return {
        memberKey: params.memberKey,
        hostId: params.hostId,
        status: 'member-busy',
        summary: 'Another gate or launch is already running for this member.',
        outputTail: null
      }
    }

    const tempWorktrees =
      params.check === 'fails-at-base-passes-now' && params.workspace.kind === 'git'
        ? [
            {
              memberKey: params.memberKey,
              path: this.tempWorktreePath(params.workstreamId, params.memberKey)
            }
          ]
        : []

    const startedAt = this.now().toISOString()
    const overlayRef: { current: { memberKey: string; path: string } | null } = { current: null }

    const persistIntent = async (
      overlay: { memberKey: string; path: string } | null
    ): Promise<void> => {
      overlayRef.current = overlay
      if (params.persistGateIntent) {
        await params.persistGateIntent({
          startedAt,
          priorStatus: params.priorStatus ?? 'open',
          tempWorktrees,
          overlay
        })
      } else {
        const peerIntent: PeerGateIntentRecord = {
          workspaceKey: params.memberKey,
          memberPath: params.workspace.path,
          startedAt,
          tempWorktrees,
          overlay
        }
        await writeJsonAtomic(this.peerIntentPathFor(params.memberKey), peerIntent)
      }
    }

    const clearIntent = async (): Promise<void> => {
      await (params.persistGateIntent
        ? params.persistGateIntent(null)
        : rm(this.peerIntentPathFor(params.memberKey), { force: true })
      ).catch(() => undefined)
    }

    try {
      // Step 2: Persist intent before creating temp worktrees or overlaying files.
      await persistIntent(null)

      // Step 3: Snapshot HEAD, porcelain status, and turn-start count BEFORE idle check.
      const turnsBefore = this.deps.turnsStartedIn?.(params.memberKey) ?? 0
      const headBefore =
        params.workspace.kind === 'git' ? await readHeadOid(params.workspace.path) : null
      const recordsBefore =
        params.workspace.kind === 'git' ? await readGitPorcelainRecords(params.workspace.path) : []

      // Step 4: Idle check.
      if (await this.isMemberBusy(params.memberKey)) {
        return {
          memberKey: params.memberKey,
          hostId: params.hostId,
          status: 'member-busy',
          summary: 'Member has an active or attention-waiting agent session.',
          outputTail: null
        }
      }

      // Step 5: Clean check (git members only; folder members skip).
      const ignoredWrittenSet = new Set<string>()
      if (params.workspace.kind === 'git') {
        const expectedShaByPath = new Map(
          params.checkWrittenPaths.map((entry) => [entry.path, entry.sha256])
        )
        let dirty = false
        for (const record of recordsBefore) {
          if (record.xy !== '??') {
            dirty = true
            break
          }
          const expectedSha = expectedShaByPath.get(record.path)
          if (!expectedSha) {
            dirty = true
            break
          }
          try {
            const content = await readFile(join(params.workspace.path, record.path))
            if (createHash('sha256').update(content).digest('hex') === expectedSha) {
              ignoredWrittenSet.add(`${record.path}\0${expectedSha}`)
            } else {
              dirty = true
              break
            }
          } catch {
            dirty = true
            break
          }
        }
        if (dirty) {
          return {
            memberKey: params.memberKey,
            hostId: params.hostId,
            status: 'commit-first',
            summary: 'Commit or clean uncommitted changes before running the gate.',
            outputTail: null
          }
        }
      }

      // Step 6: Run check.
      const checkOutcome = await this.runCheckStep({
        params,
        tempWorktreePath: tempWorktrees[0]?.path ?? null,
        persistOverlay: (overlay) => persistIntent(overlay)
      })

      // Step 7: Verify (HEAD moved, turn started, or idle check now fails -> member-changed, NO restore).
      const headAfter =
        params.workspace.kind === 'git' ? await readHeadOid(params.workspace.path) : null
      const turnsAfter = this.deps.turnsStartedIn?.(params.memberKey) ?? 0
      const busyAfter = await this.isMemberBusy(params.memberKey)

      if (headAfter !== headBefore || turnsAfter > turnsBefore || busyAfter) {
        return {
          memberKey: params.memberKey,
          hostId: params.hostId,
          status: 'check-error',
          reason: 'member-changed',
          summary: 'Member changed while the gate check was running.',
          outputTail: checkOutcome.outputTail
        }
      }

      // Step 8: Restore (ONLY when verify passed).
      let newCheckWrittenPaths: { path: string; sha256: string }[] | undefined
      if (params.workspace.kind === 'git') {
        if (overlayRef.current) {
          try {
            const restored = await restoreOverlayFile(
              params.workspace.path,
              overlayRef.current.path
            )
            if (!restored) {
              return {
                memberKey: params.memberKey,
                hostId: params.hostId,
                status: 'check-error',
                summary:
                  'Failed to restore overlaid reproduction test: overlay path could not be resolved safely.',
                outputTail: checkOutcome.outputTail
              }
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            return {
              memberKey: params.memberKey,
              hostId: params.hostId,
              status: 'check-error',
              summary: `Failed to restore overlaid reproduction test: ${message}`,
              outputTail: checkOutcome.outputTail
            }
          }
        }
        const restoreResult = await this.restoreGitMemberWrites({
          workstreamId: params.workstreamId,
          memberPath: params.workspace.path,
          headOid: headBefore ?? 'unborn',
          ignoredWrittenSet
        })
        if (!restoreResult.ok) {
          return {
            memberKey: params.memberKey,
            hostId: params.hostId,
            status: 'check-error',
            summary: restoreResult.summary,
            outputTail: checkOutcome.outputTail
          }
        }
        newCheckWrittenPaths = restoreResult.newCheckWrittenPaths
      }

      return {
        ...checkOutcome,
        memberKey: params.memberKey,
        hostId: params.hostId,
        ...(newCheckWrittenPaths && newCheckWrittenPaths.length > 0
          ? { newCheckWrittenPaths }
          : {})
      }
    } finally {
      await clearIntent()
      release()
    }
  }

  private async runCheckStep(args: {
    params: CycleParams
    tempWorktreePath: string | null
    persistOverlay: (overlay: { memberKey: string; path: string }) => Promise<void>
  }): Promise<MemberGateCheckResult> {
    const { params, tempWorktreePath, persistOverlay } = args
    const baseResult = {
      memberKey: params.memberKey,
      hostId: params.hostId
    }

    switch (params.check) {
      case 'draft-pr-open': {
        if (params.workspace.kind === 'folder') {
          return {
            ...baseResult,
            status: 'not-applicable',
            reason: 'folder-workspace',
            summary: 'Draft PR check is not applicable to folder workspaces.',
            outputTail: null
          }
        }
        if (!params.workspace.branch) {
          return {
            ...baseResult,
            status: 'failed',
            summary: 'Member is on a detached HEAD with no branch.',
            outputTail: null
          }
        }
        try {
          const review = await this.deps.getHostedReviewForBranch({
            repoSelector: params.workspace.repoId,
            branch: params.workspace.branch,
            force: true
          })
          if (review !== null && review.state === 'draft') {
            return {
              ...baseResult,
              status: 'passed',
              summary: `Draft review #${review.number} is open (${review.url}).`,
              outputTail: null
            }
          }
          return {
            ...baseResult,
            status: 'failed',
            summary: review
              ? `Review #${review.number} is ${review.state}, expected draft.`
              : `No open draft PR/MR found for branch ${params.workspace.branch}.`,
            outputTail: null
          }
        } catch (error) {
          return {
            ...baseResult,
            status: 'check-error',
            summary: `Failed to check hosted review: ${error instanceof Error ? error.message : String(error)}`,
            outputTail: null
          }
        }
      }

      case 'tests-pass':
      case 'shell': {
        if (!params.command?.trim()) {
          return {
            ...baseResult,
            status: 'check-error',
            summary: `Missing command for ${params.check} gate.`,
            outputTail: null
          }
        }
        const outcome = await runShellCommand(
          params.command,
          params.workspace.path,
          params.timeoutSeconds
        )
        const outputTail = formatOutputTail(outcome.output)
        if (
          outcome.timedOut ||
          outcome.spawnError ||
          outcome.exitCode === 126 ||
          outcome.exitCode === 127
        ) {
          return {
            ...baseResult,
            status: 'check-error',
            summary: outcome.timedOut
              ? `Gate command timed out after ${params.timeoutSeconds}s.`
              : `Gate command failed to run (exit ${String(outcome.exitCode)}).`,
            outputTail
          }
        }
        if (outcome.exitCode === 0) {
          return {
            ...baseResult,
            status: 'passed',
            summary: 'Gate command passed.',
            outputTail
          }
        }
        return {
          ...baseResult,
          status: 'failed',
          summary: `Gate command failed with exit ${String(outcome.exitCode)}.`,
          outputTail
        }
      }

      case 'test-fails-now': {
        if (!params.command?.trim() || !params.testFilePath?.trim()) {
          return {
            ...baseResult,
            status: 'failed',
            summary: 'Reproduction test command and file path must be declared.',
            outputTail: null
          }
        }
        const resolvedTest = await resolveMemberRelativeFile(
          params.workspace.path,
          params.testFilePath
        )
        if (!resolvedTest) {
          return {
            ...baseResult,
            status: 'check-error',
            summary: `Declared test file "${params.testFilePath}" escapes member workspace or traverses a symlink.`,
            outputTail: null
          }
        }
        const run = await runShellCommand(
          params.command,
          params.workspace.path,
          params.timeoutSeconds
        )
        const outputTail = formatOutputTail(run.output)
        const classified = classifyTestRunnerOutcome({
          exitCode: run.exitCode,
          timedOut: run.timedOut,
          spawnError: run.spawnError,
          output: run.output,
          failedTestPattern: params.failedTestPattern
        })
        if (classified === 'check-error') {
          return {
            ...baseResult,
            status: 'check-error',
            summary: run.timedOut
              ? `Reproduction test timed out after ${params.timeoutSeconds}s.`
              : 'Reproduction test produced a runner/check error instead of a test failure.',
            outputTail
          }
        }
        if (classified === 'passed') {
          return {
            ...baseResult,
            status: 'failed',
            summary: 'Expected reproduction test to fail, but it passed.',
            outputTail
          }
        }

        const verifiedTestTarget = await resolveMemberRelativeFile(
          params.workspace.path,
          params.testFilePath
        )
        if (!verifiedTestTarget) {
          return {
            ...baseResult,
            status: 'check-error',
            summary: `Declared test file "${params.testFilePath}" escapes member workspace or traverses a symlink.`,
            outputTail
          }
        }
        let utf8: string
        try {
          utf8 = await readUtf8NoFollow(verifiedTestTarget.absPath)
        } catch (error) {
          if (fileErrorCode(error) === 'ENOENT') {
            return {
              ...baseResult,
              status: 'failed',
              summary: `Declared test file "${params.testFilePath}" does not exist.`,
              outputTail
            }
          }
          return {
            ...baseResult,
            status: 'check-error',
            summary:
              fileErrorCode(error) === 'ELOOP'
                ? `Declared test file "${params.testFilePath}" escapes member workspace or traverses a symlink.`
                : `Could not read declared test file "${params.testFilePath}".`,
            outputTail
          }
        }
        const byteLength = Buffer.byteLength(utf8, 'utf8')
        if (byteLength > MAX_LOCKED_TEST_BYTES) {
          return {
            ...baseResult,
            status: 'check-error',
            reason: 'test-too-large',
            summary: `Declared test file exceeds ${MAX_LOCKED_TEST_BYTES} bytes.`,
            outputTail
          }
        }
        return {
          ...baseResult,
          status: 'passed',
          summary: 'Reproduction test failed as expected and was captured.',
          outputTail,
          lockedContents: { utf8, sha256: sha256Hex(utf8) }
        }
      }

      case 'fails-at-base-passes-now': {
        if (params.workspace.kind === 'folder') {
          return {
            ...baseResult,
            status: 'not-applicable',
            reason: 'folder-workspace',
            summary: 'fails-at-base-passes-now is not applicable to folder workspaces.',
            outputTail: null
          }
        }
        if (!params.command?.trim() || !params.testFilePath?.trim()) {
          return {
            ...baseResult,
            status: 'failed',
            summary: 'No reproduction test command and file path available.',
            outputTail: null
          }
        }
        if (!params.startingCommit || !tempWorktreePath) {
          return {
            ...baseResult,
            status: 'check-error',
            summary: 'Missing startingCommit for base-commit verification.',
            outputTail: null
          }
        }
        const resolvedTest = await resolveMemberRelativeFile(
          params.workspace.path,
          params.testFilePath
        )
        if (!resolvedTest) {
          return {
            ...baseResult,
            status: 'check-error',
            summary: `Test file "${params.testFilePath}" escapes member workspace or traverses a symlink.`,
            outputTail: null
          }
        }

        // Resolve locked contents (provided or read from latest commit when Reproduce was skipped).
        let lockedUtf8: string
        let lockedSha: string
        if (params.locked) {
          if (sha256Hex(params.locked.contentsUtf8) !== params.locked.contentsSha256) {
            return {
              ...baseResult,
              status: 'check-error',
              reason: 'locked-test-corrupt',
              summary: 'Locked reproduction test failed sha256 verification.',
              outputTail: null
            }
          }
          lockedUtf8 = params.locked.contentsUtf8
          lockedSha = params.locked.contentsSha256
        } else {
          const atHead = await readGitFileAtHead(params.workspace.path, resolvedTest.gitRelPath)
          if (atHead === null) {
            return {
              ...baseResult,
              status: 'failed',
              summary: `Declared test file "${params.testFilePath}" is not committed at HEAD.`,
              outputTail: null
            }
          }
          if (Buffer.byteLength(atHead, 'utf8') > MAX_LOCKED_TEST_BYTES) {
            return {
              ...baseResult,
              status: 'check-error',
              reason: 'test-too-large',
              summary: `Declared test file exceeds ${MAX_LOCKED_TEST_BYTES} bytes.`,
              outputTail: null
            }
          }
          lockedUtf8 = atHead
          lockedSha = sha256Hex(atHead)
        }

        // 1. Base half in temp detached worktree.
        let baseRun: ShellCommandOutcome
        try {
          await mkdir(dirname(tempWorktreePath), { recursive: true })
          await gitExecFileAsync(
            ['worktree', 'add', '--detach', tempWorktreePath, params.startingCommit],
            { cwd: params.workspace.path }
          )
          await linkIgnoredDependencyDirs(params.workspace.path, tempWorktreePath)
          const resolvedBaseTest = await resolveMemberRelativeFile(
            tempWorktreePath,
            resolvedTest.gitRelPath
          )
          if (!resolvedBaseTest) {
            return {
              ...baseResult,
              status: 'check-error',
              summary: `Base worktree test file "${params.testFilePath}" escapes worktree or traverses a symlink.`,
              outputTail: null
            }
          }
          await mkdir(dirname(resolvedBaseTest.absPath), { recursive: true })
          try {
            await writeUtf8NoFollow(resolvedBaseTest.absPath, lockedUtf8)
          } catch (error) {
            if (fileErrorCode(error) === 'ELOOP') {
              return {
                ...baseResult,
                status: 'check-error',
                summary: `Base worktree test file "${params.testFilePath}" escapes worktree or traverses a symlink.`,
                outputTail: null
              }
            }
            throw error
          }
          baseRun = await runShellCommand(params.command, tempWorktreePath, params.timeoutSeconds)
        } finally {
          await removeTempWorktree(params.workspace.path, tempWorktreePath)
        }

        const baseTail = formatOutputTail(baseRun.output)
        const baseOutcome = classifyTestRunnerOutcome({
          exitCode: baseRun.exitCode,
          timedOut: baseRun.timedOut,
          spawnError: baseRun.spawnError,
          output: baseRun.output,
          failedTestPattern: params.failedTestPattern
        })
        if (baseOutcome === 'check-error') {
          return {
            ...baseResult,
            status: 'check-error',
            summary: baseRun.timedOut
              ? `Base-commit test timed out after ${params.timeoutSeconds}s.`
              : 'Base-commit test produced a runner/check error instead of a test failure.',
            outputTail: baseTail
          }
        }
        if (baseOutcome === 'passed') {
          return {
            ...baseResult,
            status: 'failed',
            summary: 'Expected reproduction test to fail at startingCommit, but it passed.',
            outputTail: baseTail
          }
        }

        // 2. Latest half in member worktree (overlay if committed sha differs).
        const committedAtHead = await readGitFileAtHead(
          params.workspace.path,
          resolvedTest.gitRelPath
        )
        const committedSha = committedAtHead !== null ? sha256Hex(committedAtHead) : null
        const reproTestModifiedByFix = committedSha !== lockedSha

        if (reproTestModifiedByFix) {
          const resolvedOverlayTarget = await resolveMemberRelativeFile(
            params.workspace.path,
            resolvedTest.gitRelPath
          )
          if (!resolvedOverlayTarget) {
            return {
              ...baseResult,
              status: 'check-error',
              summary: `Overlay test file "${params.testFilePath}" escapes member workspace or traverses a symlink.`,
              outputTail: null
            }
          }
          await persistOverlay({ memberKey: params.memberKey, path: resolvedOverlayTarget.gitRelPath })
          const verifiedOverlayTarget = await resolveMemberRelativeFile(
            params.workspace.path,
            resolvedTest.gitRelPath
          )
          if (!verifiedOverlayTarget) {
            return {
              ...baseResult,
              status: 'check-error',
              summary: `Overlay test file "${params.testFilePath}" escapes member workspace or traverses a symlink.`,
              outputTail: null
            }
          }
          await mkdir(dirname(verifiedOverlayTarget.absPath), { recursive: true })
          try {
            await writeUtf8NoFollow(verifiedOverlayTarget.absPath, lockedUtf8)
          } catch (error) {
            if (fileErrorCode(error) === 'ELOOP') {
              return {
                ...baseResult,
                status: 'check-error',
                summary: `Overlay test file "${params.testFilePath}" escapes member workspace or traverses a symlink.`,
                outputTail: null
              }
            }
            throw error
          }
        }

        const latestRun = await runShellCommand(
          params.command,
          params.workspace.path,
          params.timeoutSeconds
        )
        const latestTail = formatOutputTail(latestRun.output)
        const latestOutcome = classifyTestRunnerOutcome({
          exitCode: latestRun.exitCode,
          timedOut: latestRun.timedOut,
          spawnError: latestRun.spawnError,
          output: latestRun.output,
          failedTestPattern: params.failedTestPattern
        })

        if (latestOutcome === 'check-error') {
          return {
            ...baseResult,
            status: 'check-error',
            summary: latestRun.timedOut
              ? `Latest-commit test timed out after ${params.timeoutSeconds}s.`
              : 'Latest-commit test produced a runner/check error.',
            outputTail: latestTail,
            ...(reproTestModifiedByFix ? { reproTestModifiedByFix: true } : {})
          }
        }
        if (latestOutcome === 'test-failed') {
          return {
            ...baseResult,
            status: 'failed',
            summary: 'Reproduction test still fails at latest commit.',
            outputTail: latestTail,
            ...(reproTestModifiedByFix ? { reproTestModifiedByFix: true } : {})
          }
        }
        return {
          ...baseResult,
          status: 'passed',
          summary: 'Reproduction test failed at base commit and passed at latest commit.',
          outputTail: latestTail,
          ...(reproTestModifiedByFix ? { reproTestModifiedByFix: true } : {})
        }
      }
    }
  }

  private async restoreGitMemberWrites(args: {
    workstreamId: string | null
    memberPath: string
    headOid: string
    ignoredWrittenSet: ReadonlySet<string>
  }): Promise<
    | { ok: true; newCheckWrittenPaths: { path: string; sha256: string }[] }
    | { ok: false; summary: string }
  > {
    const recordsAfter = await readGitPorcelainRecords(args.memberPath)
    const trackedPaths: string[] = []
    const stagedNewPaths: string[] = []
    const untrackedPaths: string[] = []

    for (const record of recordsAfter) {
      if (record.xy === '??') {
        untrackedPaths.push(record.path)
      } else if (record.xy[0] === 'A') {
        stagedNewPaths.push(record.path)
      } else {
        trackedPaths.push(record.path)
      }
    }

    if (trackedPaths.length > 0) {
      const diffArgs =
        args.headOid === 'unborn'
          ? ['diff', '--', ...trackedPaths]
          : ['diff', 'HEAD', '--', ...trackedPaths]
      try {
        const { stdout: patch } = await gitExecFileAsync(diffArgs, { cwd: args.memberPath })
        if (patch.length > 0) {
          const patchDir = args.workstreamId
            ? join(this.deps.userDataDir, 'workstream-pipelines', args.workstreamId, 'gate-restores')
            : join(this.deps.userDataDir, 'workstream-pipelines', 'peer-gate-restores')
          await mkdir(patchDir, { recursive: true })
          await writeFile(join(patchDir, `${createUlid()}.patch`), patch, 'utf8')
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          ok: false,
          summary: `Failed to capture recovery patch before restoring tracked files; leaving worktree untouched (${message}).`
        }
      }
      const checkoutArgs =
        args.headOid === 'unborn'
          ? ['checkout', '--', ...trackedPaths]
          : ['checkout', 'HEAD', '--', ...trackedPaths]
      try {
        await gitExecFileAsync(checkoutArgs, { cwd: args.memberPath })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          ok: false,
          summary: `Failed to restore tracked member changes after saving recovery patch (${message}).`
        }
      }
    }

    if (stagedNewPaths.length > 0) {
      try {
        await gitExecFileAsync(['reset', 'HEAD', '--', ...stagedNewPaths], { cwd: args.memberPath })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          ok: false,
          summary: `Failed to unstage check-created paths (${message}).`
        }
      }
      untrackedPaths.push(...stagedNewPaths)
    }

    const newCheckWrittenPaths: { path: string; sha256: string }[] = []
    for (const relPath of untrackedPaths) {
      try {
        const content = await readFile(join(args.memberPath, relPath))
        const sha256 = createHash('sha256').update(content).digest('hex')
        if (!args.ignoredWrittenSet.has(`${relPath}\0${sha256}`)) {
          newCheckWrittenPaths.push({ path: relPath, sha256 })
        }
      } catch {
        // Ignore unreadable untracked entries.
      }
    }
    return { ok: true, newCheckWrittenPaths }
  }
}
