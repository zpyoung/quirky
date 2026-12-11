import type {
  CiGateSpec,
  GateCacheEntry,
  GateRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { dispatchCiRun } from './pipeline-ci-gate'
import { cleanTreeHash, lookupCache, recordCacheEntry } from './pipeline-gate-cache'
import {
  createUlid,
  formatOutputTail,
  runShellCommand,
  type ShellCommandOutcome
} from './pipeline-gate-git'

export type RunGateCommandsInput = {
  repoPath: string
  memberKey: string
  kind: GateRecord['kind']
  base: string
  commands: string[]
  ci: CiGateSpec | null
  timeoutSeconds: number
  head: string
  cache?: Record<string, GateCacheEntry>
  remote?: string
  branch?: string
  now?: () => Date
}

export type RunGateCommandsResult = {
  record: GateRecord
  cacheUpdates: Record<string, GateCacheEntry>
}

type GateCommandsDeps = { dispatchCiRun: typeof dispatchCiRun }

type RecordOutcome = Pick<
  GateRecord,
  'result' | 'via' | 'ciRunUrl' | 'failedCommand' | 'outputTail'
>

function didNotRun(outcome: ShellCommandOutcome): boolean {
  return (
    outcome.timedOut || outcome.spawnError || outcome.exitCode === 126 || outcome.exitCode === 127
  )
}

function outcomeTail(outcome: ShellCommandOutcome, timeoutSeconds: number): string | null {
  const tail = formatOutputTail(outcome.output)
  if (!outcome.timedOut) {
    return tail
  }
  const note = `Command timed out after ${timeoutSeconds}s.`
  return tail ? `${note}\n${tail}` : note
}

/**
 * Runs a gate's commands locally, or as one CI workflow run when `ci` is set. Reuses passed cache
 * entries for the same clean tree. Touches no workstream state: the caller persists both results.
 */
export async function runGateCommands(
  input: RunGateCommandsInput,
  deps: GateCommandsDeps = { dispatchCiRun }
): Promise<RunGateCommandsResult> {
  const now = input.now ?? (() => new Date())
  const toRecord = (outcome: RecordOutcome): GateRecord => ({
    id: createUlid(),
    kind: input.kind,
    memberKey: input.memberKey,
    base: input.base,
    head: input.head,
    commands: input.commands,
    ...outcome,
    at: now().toISOString()
  })

  if (input.ci) {
    const ci = await runCiGate(input, input.ci, deps)
    return { record: toRecord({ ...ci, via: 'ci', failedCommand: null }), cacheUpdates: {} }
  }

  let cacheUpdates: Record<string, GateCacheEntry> = {}
  for (const command of input.commands) {
    const treeHash = await cleanTreeHash(input.repoPath)
    const known = { gateCache: { ...input.cache, ...cacheUpdates } }
    if (treeHash && lookupCache(known, treeHash, command)) {
      continue
    }
    const outcome = await runShellCommand(command, input.repoPath, input.timeoutSeconds)
    const outputTail = outcomeTail(outcome, input.timeoutSeconds)
    if (didNotRun(outcome) || outcome.exitCode !== 0) {
      const result = didNotRun(outcome) ? 'check-error' : 'failed'
      return {
        record: toRecord({
          result,
          via: 'local',
          ciRunUrl: null,
          failedCommand: command,
          outputTail
        }),
        cacheUpdates
      }
    }
    if (treeHash) {
      cacheUpdates = recordCacheEntry(cacheUpdates, treeHash, command, {
        status: 'passed',
        exitCode: 0,
        ranAt: now().toISOString(),
        via: 'local',
        ciRunUrl: null,
        outputTail,
        waitingForSlotSince: null,
        degraded: null
      })
    }
  }
  return {
    record: toRecord({
      result: 'passed',
      via: 'local',
      ciRunUrl: null,
      failedCommand: null,
      outputTail: null
    }),
    cacheUpdates
  }
}

async function runCiGate(
  input: RunGateCommandsInput,
  ci: CiGateSpec,
  deps: GateCommandsDeps
): Promise<Pick<RecordOutcome, 'result' | 'ciRunUrl' | 'outputTail'>> {
  if (!input.remote || !input.branch) {
    return {
      result: 'check-error',
      ciRunUrl: null,
      outputTail: 'A CI gate needs a remote and a branch to push and dispatch.'
    }
  }
  const outcome = await deps.dispatchCiRun({
    repoPath: input.repoPath,
    remote: input.remote,
    branch: input.branch,
    head: input.head,
    ci,
    timeoutSeconds: input.timeoutSeconds
  })
  return { result: outcome.result, ciRunUrl: outcome.runUrl, outputTail: outcome.outputTail }
}
