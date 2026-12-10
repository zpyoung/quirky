import type { CommitMessagePlan } from '../../shared/commit-message-plan'
import { isSshRequestOutcomeUnverifiable } from '../ssh/ssh-channel-multiplexer'
import { WINDOWS_BATCH_UNSAFE_ARGUMENTS_ERROR } from '../../shared/windows-batch-spawn'
import {
  finalizeFromAgentOutput,
  userFacingUnsafeWindowsBatchArgs
} from './source-control-agent-failure'
import { SOURCE_CONTROL_GENERATION_TIMEOUT_MS } from './source-control-generation-limits'
import { promptFilePlanAsStdin } from './source-control-prompt-files'
import type {
  InternalTextGenerationResult,
  RemoteCommitMessageExecResult,
  RemoteGenerationTarget,
  TextGenerationOperation
} from './source-control-text-generation-types'

export async function runRemoteSourceControlPlan(input: {
  plan: CommitMessagePlan
  target: RemoteGenerationTarget
  emptyResultName: string
  operation: TextGenerationOperation
}): Promise<InternalTextGenerationResult> {
  const { target, operation } = input
  // a remote host has no staged files, so a file-delivered prompt rides stdin there
  const plan = promptFilePlanAsStdin(input.plan)
  let result: RemoteCommitMessageExecResult
  try {
    result = await target.execute(plan, target.cwd, SOURCE_CONTROL_GENERATION_TIMEOUT_MS, operation)
  } catch (error) {
    console.error('[commit-message] Remote generator request failed:', error)
    if (isSshRequestOutcomeUnverifiable(error)) {
      return {
        success: false,
        error: `${plan.label} took longer than ${SOURCE_CONTROL_GENERATION_TIMEOUT_MS / 1000}s to respond and may still be running on the remote host.`
      }
    }
    return {
      success: false,
      error: `${plan.label} could not be reached on the ${target.missingBinaryLocation}. Try again after the SSH connection recovers.`
    }
  }
  if (result.spawnError) {
    if (result.spawnError === WINDOWS_BATCH_UNSAFE_ARGUMENTS_ERROR) {
      return { success: false, error: userFacingUnsafeWindowsBatchArgs(plan.label) }
    }
    if (/ENOENT/i.test(result.spawnError)) {
      return {
        success: false,
        error: `${plan.binary} not found on the ${target.missingBinaryLocation}. Install ${plan.label} there.`
      }
    }
    console.error('[commit-message] Remote generator spawn failed:', result.spawnError)
    return {
      success: false,
      error: `${plan.label} could not be started on the ${target.missingBinaryLocation}. Check the agent command there and try again.`
    }
  }
  if (result.canceled) {
    return { success: false, error: 'Generation canceled.', canceled: true }
  }
  if (result.timedOut) {
    return {
      success: false,
      error: `Generation timed out after ${SOURCE_CONTROL_GENERATION_TIMEOUT_MS / 1000}s.`
    }
  }
  return finalizeFromAgentOutput({
    code: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    label: plan.label,
    outputFormat: plan.outputFormat,
    outputShape: operation === 'dictation-cleanup' ? 'prose' : 'git',
    emptyResultName: input.emptyResultName,
    includeLocalMacDnsHint: false,
    includeStdoutDetail:
      operation !== 'branch-name' &&
      operation !== 'conversation-name' &&
      operation !== 'dictation-cleanup'
  })
}
