import type { ScopeMember, ScopeSnapshot } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { snapshotOperationMember } from '../gates/gate-member-results'
import { scopeGateExecution } from '../gates/scoped-gate-execution'
import { sha256Hex } from '../store/pipelines-db'
import type { PipelineRunRecord } from './run-state'
import type { WorkstreamsScopePort } from './scope-port'
import { evaluateSkipCondition, type SkipFacts } from './skip-evaluator'
import type { SkipStageResults } from './stage-open'

export type SkipConditionMatch = { met: true; reason: string }

export type SkipFactCollector = {
  evaluateStage: (stage: PipelineStage) => Promise<SkipConditionMatch | null>
}

export type SkipFactCollectorInput = {
  run: PipelineRunRecord
  members: readonly ScopeMember[]
  gates: GateExecutionPorts
  /** Unique per evaluation (run, revision or operation), so a retry never replays a stale snapshot read. */
  operationSalt: string
  /** Base ref per memberKey (branch name or commit OID); overrides the host default-base lookup. */
  baseRefByMember?: Readonly<Record<string, string>>
}

const SKIP_SNAPSHOT_TIMEOUT_SECONDS = 30
const SKIP_COUNT_MARKER = '__QUIRKY_SKIP_LINES__ '

/**
 * Parses `git diff --numstat` output. Binary entries (`-`) count as zero, as natively.
 * Any other malformed line fails closed: a partial count must never satisfy a threshold.
 */

/**
 * The host keeps only the last 32 KiB of snapshot output, so a long listing arrives
 * truncated from the front. Every generated diff command therefore repeats itself to
 * append a line-count marker; a listing whose lines do not match its marker was cut
 * and must not be trusted.
 */
function splitWithSkipCount(stdout: string): string[] | null {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim().length > 0)
  const last = lines.at(-1)
  if (!last?.startsWith(SKIP_COUNT_MARKER)) {
    return null
  }
  const count = Number(last.slice(SKIP_COUNT_MARKER.length).trim())
  if (!Number.isInteger(count) || count < 0) {
    return null
  }
  const body = lines.slice(0, -1)
  return body.length === count ? body : null
}

export function parseGitDiffNumstat(stdout: string): number | null {
  const lines = splitWithSkipCount(stdout)
  if (lines === null) {
    return null
  }
  let total = 0
  for (const rawLine of lines) {
    const line = rawLine.trim()
    const parts = line.split('\t')
    if (parts.length < 3) {
      return null
    }
    for (const count of [parts[0], parts[1]]) {
      if (count === '-') {
        continue
      }
      if (!/^\d+$/.test(count ?? '')) {
        return null
      }
      total += Number(count)
    }
  }
  return total
}

/** Parses `git diff --name-only` output; null when the listing was truncated. */
export function parseGitChangedFiles(stdout: string): string[] | null {
  const lines = splitWithSkipCount(stdout)
  return lines === null ? null : lines.map((line) => line.trim())
}

/**
 * A base ref interpolated into a snapshot shell command. Branch names from the host are
 * data, not code: only a conservative ref shape (or a full commit OID) may reach the command.
 */
export function isSafeSkipBaseRef(ref: string): boolean {
  if (!ref || ref.length > 256) {
    return false
  }
  if (!/^[0-9a-f]{40}$/.test(ref) && !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref)) {
    return false
  }
  if (ref.includes('..') || ref.includes('//') || ref.includes('@{')) {
    return false
  }
  if (ref.endsWith('/') || ref.endsWith('.') || ref.endsWith('.lock')) {
    return false
  }
  return ref.split('/').every((part) => part.length > 0 && part !== '.')
}

/** The scope as the host sees it now, only when it is still the scope this run was started from. */
export async function readFreshScopeSnapshot(
  scope: WorkstreamsScopePort,
  run: Pick<PipelineRunRecord, 'projectKey' | 'scopeId' | 'scopeEpoch' | 'membershipRevision'>
): Promise<ScopeSnapshot | null> {
  const fetched = await scope.get(run.projectKey, run.scopeId).catch(() => null)
  if (!fetched?.found || !fetched.snapshot.active) {
    return null
  }
  const snapshot = fetched.snapshot
  if (
    snapshot.scopeId !== run.scopeId ||
    snapshot.lifecycleEpoch !== run.scopeEpoch ||
    snapshot.membershipRevision !== run.membershipRevision
  ) {
    return null
  }
  return snapshot
}

/**
 * Collects skip facts through the host's isolated execution snapshots only, mirroring the
 * native evaluator: Git facts are summed over snapshot-able Git members against each
 * member's default base, changed files fail closed when a Git member cannot be read,
 * and a shell condition runs once in the first local Git member's snapshot.
 * Every unavailable, timed-out, malformed or source-changed read yields no fact, so the
 * condition simply is not met. Remote and folder snapshot reads are unavailable in the
 * host today; they fail closed here rather than guessing.
 */
export function createSkipFactCollector(input: SkipFactCollectorInput): SkipFactCollector {
  const { run, members, gates } = input
  const scoped = scopeGateExecution(run, gates)
  const hasFolderMember = members.some((member) => member.kind === 'folder')
  const gitMembers = members.filter((member) => member.kind === 'git')
  const hasAnyGit = gitMembers.length > 0
  const hasFolderOnly = hasFolderMember && !hasAnyGit
  const snapshotableGit = gitMembers.filter((member) => !member.remote && member.hostId === 'local')

  const operationId = (kind: string, member: ScopeMember, detail: string): string => {
    const digest = sha256Hex(`${input.operationSalt}:${kind}:${detail}`).slice(0, 16)
    return `${digest}_skip_${kind}_${snapshotOperationMember(member.memberKey)}`
  }

  const baseRefCache = new Map<string, Promise<string | null>>()
  const baseRefFor = (member: ScopeMember): Promise<string | null> => {
    let pending = baseRefCache.get(member.memberKey)
    if (!pending) {
      pending = (async (): Promise<string | null> => {
        const explicit = input.baseRefByMember?.[member.memberKey]
        if (explicit !== undefined) {
          return isSafeSkipBaseRef(explicit) ? explicit : null
        }
        if (!member.repoId || !gates.inspectRepository) {
          return null
        }
        const result = await gates
          .inspectRepository({
            projectKey: run.projectKey,
            repoId: member.repoId,
            kind: 'default-base',
            ...(gates.supportsScopeExecution && run.lease
              ? {
                  scope: {
                    workspaceId: member.workspaceId,
                    hostId: member.hostId,
                    scope: {
                      runId: run.runId,
                      scopeId: run.scopeId,
                      leaseId: run.lease.leaseId,
                      token: run.lease.token
                    }
                  }
                }
              : {})
          })
          .catch(() => null)
        if (!result || result.state !== 'base') {
          return null
        }
        return isSafeSkipBaseRef(result.baseRef) ? result.baseRef : null
      })()
      baseRefCache.set(member.memberKey, pending)
    }
    return pending
  }

  const runGitDiff = async (member: ScopeMember, args: string[]): Promise<string | null> => {
    const baseRef = await baseRefFor(member)
    if (!baseRef) {
      return null
    }
    const result = await scoped
      .runSnapshot({
        operationId: operationId(args[0] ?? 'git', member, baseRef),
        projectKey: run.projectKey,
        workspaceId: member.workspaceId,
        hostId: member.hostId,
        command: `git diff --no-color --no-ext-diff --no-textconv ${args[1]} '${baseRef}...HEAD' || exit 1; git diff --no-color --no-ext-diff --no-textconv ${args[1]} '${baseRef}...HEAD' | wc -l | tr -d ' ' | sed 's/^/__QUIRKY_SKIP_LINES__ /'`,
        timeoutSeconds: SKIP_SNAPSHOT_TIMEOUT_SECONDS
      })
      .catch(() => null)
    if (
      !result ||
      result.status !== 'completed' ||
      result.timedOut ||
      result.exitCode !== 0 ||
      result.sourceChanged
    ) {
      return null
    }
    if (
      result.headBefore !== null &&
      result.headAfter !== null &&
      result.headBefore !== result.headAfter
    ) {
      return null
    }
    return result.stdout
  }

  let diffLinesPending: Promise<number | null> | undefined
  const diffLines = (): Promise<number | null> => {
    diffLinesPending ??= (async (): Promise<number | null> => {
      if (hasFolderOnly || !hasAnyGit || snapshotableGit.length !== gitMembers.length) {
        return null
      }
      let total = 0
      for (const member of snapshotableGit) {
        const stdout = await runGitDiff(member, ['numstat', '--numstat'])
        if (stdout === null) {
          return null
        }
        const count = parseGitDiffNumstat(stdout)
        if (count === null) {
          return null
        }
        total += count
      }
      return total
    })()
    return diffLinesPending
  }

  let changedFilesPending: Promise<string[] | null> | undefined
  const changedFiles = (): Promise<string[] | null> => {
    changedFilesPending ??= (async (): Promise<string[] | null> => {
      if (hasFolderOnly || !hasAnyGit || snapshotableGit.length !== gitMembers.length) {
        return null
      }
      const files: string[] = []
      for (const member of snapshotableGit) {
        const stdout = await runGitDiff(member, ['name-only', '--name-only'])
        if (stdout === null) {
          return null
        }
        const memberFiles = parseGitChangedFiles(stdout)
        if (memberFiles === null) {
          return null
        }
        files.push(...memberFiles)
      }
      return files
    })()
    return changedFilesPending
  }
  // The host caps one env value at 1024 characters; keep the longest fitting prefix.
  const membersEnv = (): string => {
    let value = ''
    for (const entry of snapshotableGit) {
      const next = value ? `${value}\n${entry.workspaceId}` : entry.workspaceId
      if (next.length > 1024) {
        break
      }
      value = next
    }
    return value
  }

  const shellCache = new Map<string, Promise<number | null>>()
  const shellExitCode = (command: string): Promise<number | null> => {
    let pending = shellCache.get(command)
    if (!pending) {
      pending = (async (): Promise<number | null> => {
        const member = snapshotableGit[0]
        if (!member) {
          return null
        }
        const result = await scoped
          .runSnapshot({
            operationId: operationId('shell', member, command),
            projectKey: run.projectKey,
            workspaceId: member.workspaceId,
            hostId: member.hostId,
            command,
            env: {
              QUIRKY_PIPELINE_MEMBERS: membersEnv()
            },
            timeoutSeconds: SKIP_SNAPSHOT_TIMEOUT_SECONDS
          })
          .catch(() => null)
        if (!result || result.status !== 'completed' || result.timedOut || result.sourceChanged) {
          return null
        }
        if (
          result.headBefore !== null &&
          result.headAfter !== null &&
          result.headBefore !== result.headAfter
        ) {
          return null
        }
        return result.exitCode
      })()
      shellCache.set(command, pending)
    }
    return pending
  }

  const factsFor = async (
    condition: PipelineStage['skipConditions'][number]
  ): Promise<SkipFacts> => {
    const facts: SkipFacts = {
      diffLines: null,
      changedFiles: null,
      hasFolderMember,
      hasFolderOnly
    }
    if (condition.kind === 'diff-lines-lt') {
      facts.diffLines = await diffLines()
    } else if (condition.kind === 'changed-files-match') {
      facts.changedFiles = await changedFiles()
    } else if (condition.kind === 'shell') {
      facts.shellExitCode = await shellExitCode(condition.command)
    }
    return facts
  }

  return {
    async evaluateStage(stage: PipelineStage): Promise<SkipConditionMatch | null> {
      if (stage.required || stage.skipConditions.length === 0) {
        return null
      }
      for (const condition of stage.skipConditions) {
        const result = evaluateSkipCondition(condition, await factsFor(condition))
        if (result.met) {
          return { met: true, reason: result.reason }
        }
      }
      return null
    }
  }
}

/**
 * The stages from `fromIndex` on that skip themselves, up to the first that stays. None do when the
 * scope changed meanwhile. Reading this can take minutes, so callers read the run again afterwards.
 */
export async function readStageSkips(
  { scope, gates }: { scope: WorkstreamsScopePort; gates?: GateExecutionPorts },
  run: PipelineRunRecord,
  fromIndex: number,
  operationSalt: string
): Promise<SkipStageResults> {
  const skips: SkipStageResults = new Map()
  const next = run.definition.stages[fromIndex]
  if (!gates || !next || next.required || next.skipConditions.length === 0) {
    return skips
  }
  const before = await readFreshScopeSnapshot(scope, run)
  if (!before) {
    return skips
  }
  const collector = createSkipFactCollector({ run, members: before.members, gates, operationSalt })
  for (const stage of run.definition.stages.slice(fromIndex)) {
    const match = await collector.evaluateStage(stage)
    if (!match) {
      break
    }
    skips.set(stage.id, match)
  }
  return (await readFreshScopeSnapshot(scope, run)) ? skips : new Map()
}
