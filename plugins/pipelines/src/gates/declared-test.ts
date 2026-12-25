import { gunzipSync } from 'node:zlib'
import { z } from 'zod'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { DeclaredTest, PipelineRunRecord, StageRunState } from '../engine/run-state'
import type { PipelineRunStore } from '../engine/run-store'
import type { WorkstreamsScopePort } from '../engine/scope-port'
import type { GateEvaluationSummary, GateExecutionPorts } from './gate-evaluator'
import { makeResult } from './gate-member-results'
import { scopeGateExecution } from './scoped-gate-execution'

// the host's limit for a file written into a snapshot.
const MAX_TEST_FILE_BYTES = 512 * 1024
const NOT_A_FILE = 66
// the host stops reading when the command exits, so the shell outlives its output.
const PRINT_TEST_FILE = `test -f "$TEST_FILE" || exit ${NOT_A_FILE}; gzip -c < "$TEST_FILE" | base64; sleep 1`

export const declaredTestFields = {
  testCommand: z.string().trim().min(1).max(4096).optional(),
  testFile: z
    .string()
    .min(1)
    .max(512)
    .refine(
      (path) =>
        !path.includes('\0') &&
        path
          .split(/[\\/]/)
          .every((part) => part && part !== '.' && part !== '..' && part !== '.git'),
      'testFile must be a path from the repository root, such as src/cart.test.ts.'
    )
    .optional(),
  memberKey: z.string().min(1).optional()
}

/** The last test declared or locked by this stage or one before it. */
export function latestTest(
  run: PipelineRunRecord,
  stage: PipelineStage,
  kind: 'declaredTest' | 'lockedTest'
): DeclaredTest | null {
  const { stages } = run.definition
  return (
    stages
      .slice(0, stages.findIndex(({ id }) => id === stage.id) + 1)
      .map(({ id }) => run.stages[id]?.[kind])
      .findLast((test) => test) ?? null
  )
}

export function lockedTestNote({ command, testFilePath }: DeclaredTest): string {
  return `The reproduction test is ${testFilePath}, run with:\n${command}\nQuirky checks the fix with its own copy of that file, so leave the file as it is.`
}

type DeclaredTestInput = z.infer<z.ZodObject<typeof declaredTestFields>>

/** True when the agent must name the test: to reproduce, or to fix with no test locked before it. */
export function needsDeclaredTest(stage: PipelineStage, state: StageRunState | undefined): boolean {
  if (stage.gate.kind !== 'evidence') {
    return false
  }
  return (
    stage.gate.check === 'test-fails-now' ||
    (stage.gate.check === 'fails-at-base-passes-now' &&
      (!state?.lockedTest || state.declaredTest !== null))
  )
}

/**
 * The test a hand-over declares, or the stage's earlier one, with the file's current contents.
 * Contents are absent only when the workspace can't run snapshots, which the gate then reports.
 */
export async function readDeclaredTest(
  deps: { runs: PipelineRunStore; scope: WorkstreamsScopePort; gates: GateExecutionPorts },
  projectKey: string,
  input: DeclaredTestInput & { runId: string; stageId: string }
): Promise<{ declaredTest?: DeclaredTest; lockedTestContents?: string }> {
  const run = deps.runs.getRun(projectKey, input.runId)
  const stage = run?.definition.stages.find((candidate) => candidate.id === input.stageId)
  const state = run?.stages[input.stageId]
  if (
    !run ||
    !stage ||
    !state ||
    run.currentStageId !== stage.id ||
    !needsDeclaredTest(stage, state)
  ) {
    return {}
  }
  if ((input.testCommand === undefined) !== (input.testFile === undefined)) {
    throw new Error('Pass testCommand and testFile together to declare the reproduction test.')
  }
  const command = input.testCommand ?? state.declaredTest?.command
  const testFilePath = input.testFile ?? state.declaredTest?.testFilePath
  if (!command || !testFilePath) {
    return {}
  }
  const fetched = await deps.scope.get(projectKey, run.scopeId)
  if (!fetched.found || fetched.snapshot.members.length === 0) {
    return {}
  }
  const member = declaredMember(
    fetched.snapshot.members,
    input.memberKey ?? state.declaredTest?.memberKey
  )
  return {
    declaredTest: { memberKey: member.memberKey, command, testFilePath },
    lockedTestContents: await readTestFile(run, state, member, testFilePath, deps.gates)
  }
}

function declaredMember(
  members: readonly ScopeMember[],
  memberKey: string | undefined
): ScopeMember {
  const git = members.filter((member) => member.kind === 'git')
  const candidates = git.length > 0 ? git : members
  const [only, ...others] = candidates
  const chosen =
    memberKey === undefined
      ? others.length === 0
        ? only
        : undefined
      : members.find((member) => member.memberKey === memberKey)
  if (!chosen) {
    const options = candidates.map((member) => `${member.memberKey} (${member.label})`).join(', ')
    throw new Error(`Set memberKey to the workspace that holds the test: ${options}.`)
  }
  return chosen
}

async function readTestFile(
  run: PipelineRunRecord,
  state: StageRunState,
  member: ScopeMember,
  testFilePath: string,
  gates: GateExecutionPorts
): Promise<string | undefined> {
  const read = await scopeGateExecution(run, gates).runSnapshot({
    operationId: `${run.runId}_${state.stageId}_testfile_${state.attempts + 1}`,
    projectKey: run.projectKey,
    workspaceId: member.workspaceId,
    hostId: member.hostId,
    command: PRINT_TEST_FILE,
    env: { TEST_FILE: testFilePath },
    timeoutSeconds: 60
  })
  if (read.status === 'unavailable') {
    return undefined
  }
  if (read.exitCode === NOT_A_FILE) {
    throw new Error(
      `${member.label} has no file ${testFilePath}. Commit the test and give testFile as its path from the repository root.`
    )
  }
  if (read.sourceChanged) {
    throw new Error(`${member.label} changed while ${testFilePath} was read. Hand over again.`)
  }
  try {
    // gzip's own checksum and length reject output the host cut short.
    const bytes = gunzipSync(Buffer.from(read.stdout, 'base64'), {
      maxOutputLength: MAX_TEST_FILE_BYTES
    })
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error(
      `Quirky could not read all of ${testFilePath}. The test must be a UTF-8 text file under about 24 KB once compressed, so move large fixtures out of it.`
    )
  }
}

/** Ends the check early when it has no test to run: the agent has to declare one, or it can't be read. */
export function missingTestSummary(
  check: string,
  stageState: StageRunState,
  members: readonly ScopeMember[],
  at: string
): GateEvaluationSummary | null {
  const summary = (
    outcome: 'failed' | 'unavailable',
    code: string,
    diagnostic: string,
    reason: string
  ): GateEvaluationSummary => ({
    outcome: outcome === 'failed' ? 'failed' : 'needs-approval',
    results: members.map((member) =>
      makeResult(member, check, null, outcome, code, diagnostic, null, stageState, at)
    ),
    degradedReasons: outcome === 'failed' ? [] : [code],
    reason
  })
  if (check === 'test-fails-now' && !stageState.declaredTest) {
    return summary(
      'failed',
      'missing_declared_test',
      'Declare the reproduction test: pass testCommand and testFile to stage_advance.',
      'Missing declared reproduction test.'
    )
  }
  if (check !== 'fails-at-base-passes-now' || stageState.lockedTest) {
    return null
  }
  if (stageState.declaredTest) {
    const reason =
      'Quirky could not read the declared test in this workspace, so it did not run it.'
    return summary('unavailable', 'declared_test_unreadable', reason, reason)
  }
  return summary(
    'failed',
    'missing_locked_test',
    'No earlier stage locked a reproduction test. Pass testCommand and testFile to stage_advance.',
    'Missing locked reproduction test.'
  )
}

/** A reproduction test runs only in the project that holds it; every other check runs in all of them. */
export function testMembers(
  check: string,
  stageState: StageRunState,
  members: readonly ScopeMember[]
): readonly ScopeMember[] {
  const test =
    check === 'test-fails-now'
      ? stageState.declaredTest
      : check === 'fails-at-base-passes-now'
        ? stageState.lockedTest
        : null
  return test ? members.filter((member) => member.memberKey === test.memberKey) : members
}
