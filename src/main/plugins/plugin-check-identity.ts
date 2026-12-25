import { createHash } from 'node:crypto'
import { z } from 'zod'
import type {
  CheckExpectation,
  CheckInput,
  CheckResult
} from '../../packages/plugin-sdk/check-results'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { checkName, providerNumber, revisionId } from '../../shared/plugins/plugin-check-contract'
import { workflowKey } from '../../shared/plugins/plugin-job-contract'

export const checkRun = z.strictObject({
  repoId: z.string(),
  provider: z.enum(['github-actions', 'gitlab-ci']),
  repository: z.string(),
  runId: providerNumber
})
export type CheckRun = z.infer<typeof checkRun>

/** The one existing check a wait follows. Everything here was read by the host, never sent by a plugin. */
export const checkBinding = z.strictObject({
  run: checkRun,
  workspaceId: z.string(),
  check: checkName,
  checkRunId: providerNumber,
  attempt: z.number().int().min(1),
  revision: revisionId
})
export type CheckBinding = z.infer<typeof checkBinding>

/** No provider prose: names are only compared, and every reason is one the host wrote. */
export const observedCheck = z.strictObject({
  id: providerNumber,
  name: z.string(),
  attempt: z.number().int().min(1),
  revision: revisionId.nullable(),
  status: z.enum(['pending', 'passed', 'failed', 'canceled', 'skipped', 'unavailable']),
  reason: workflowKey.nullable()
})
export type ObservedCheck = z.infer<typeof observedCheck>
export const checkRunObservation = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('read'), checks: z.array(observedCheck) }),
  z.strictObject({ state: z.literal('unavailable'), reason: workflowKey })
])
export type CheckRunObservation = z.infer<typeof checkRunObservation>

export type CheckTask = { id: string; generation: number }

const digest = (parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

function identity(
  { run, workspaceId }: CheckBinding,
  task: CheckTask,
  check: string,
  input: CheckInput,
  revision: string | null,
  attempt: number
): CheckExpectation {
  return {
    version: 1,
    checkId: check,
    member: { key: workspaceId, host: LOCAL_EXECUTION_HOST_ID },
    input,
    testDigest: digest([run.provider, run.repository, check]),
    configDigest: revision && digest([run.provider, run.repository, run.runId, revision]),
    environment: run.provider,
    requirementRevision: null,
    grant: { id: task.id, revision: String(task.generation) },
    attempt
  }
}

const cleanTree = (head: string): CheckInput => ({
  kind: 'git-worktree',
  base: null,
  head,
  changes: 'clean'
})

/** What the wait needs. `input` is the workspace as it is now, once it has been read again. */
export function checkExpectation(
  binding: CheckBinding,
  task: CheckTask,
  input: CheckInput = cleanTree(binding.revision)
): CheckExpectation {
  return identity(binding, task, binding.check, input, binding.revision, binding.attempt)
}

/** Built from what the provider reported, so assessing it against the expectation proves the match. */
export function observedCheckResult(
  binding: CheckBinding,
  task: CheckTask,
  seen: ObservedCheck,
  observedAt: number
): CheckResult {
  const input: CheckInput = seen.revision
    ? cleanTree(seen.revision)
    : { kind: 'unavailable', reason: 'revision_unknown' }
  return {
    ...identity(binding, task, seen.name, input, seen.revision, seen.attempt),
    status: seen.status,
    reason: seen.reason,
    observedAt: new Date(observedAt).toISOString(),
    evidence: [
      {
        id: `${binding.run.provider}:${binding.run.runId}:${seen.attempt}:${seen.id}`,
        digest: null
      }
    ]
  }
}
