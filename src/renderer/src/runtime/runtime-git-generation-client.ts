import { SOURCE_CONTROL_GENERATION_RPC_TIMEOUT_MS } from '../../../shared/source-control-generation-rpc-timeout'
import { antigravityGenerationCompatibilityError } from './antigravity-generation-compatibility'
import {
  callRuntimeGit,
  getRuntimeCommitMessageSettings,
  type RuntimeGenerateCommitMessageOverrides,
  type RuntimeGenerateCommitMessageResult,
  type RuntimeGeneratePullRequestFieldsOverrides,
  type RuntimeGeneratePullRequestFieldsResult,
  type RuntimeGitContext,
  type RuntimePullRequestGenerationInput
} from './runtime-git-client-context'

const GENERATION_TIMEOUT = { timeoutMs: SOURCE_CONTROL_GENERATION_RPC_TIMEOUT_MS }
const CANCEL_TIMEOUT = { timeoutMs: 5_000 }

async function generate<TResult>(
  context: RuntimeGitContext,
  operation: 'commitMessage' | 'pullRequest',
  method: 'git.generateCommitMessage' | 'git.generatePullRequestFields',
  input: Partial<RuntimePullRequestGenerationInput>,
  overrides: RuntimeGenerateCommitMessageOverrides | undefined
): Promise<TResult | { success: false; error: string }> {
  const compatibilityError =
    context.target.kind === 'environment'
      ? await antigravityGenerationCompatibilityError(
          context.target.environmentId,
          context,
          operation,
          overrides
        )
      : null
  if (compatibilityError) {
    return { success: false, error: compatibilityError }
  }
  return callRuntimeGit<TResult>(
    context,
    method,
    {
      ...input,
      // this machine's host reads the same settings itself; only a paired one needs them sent
      ...(context.target.kind === 'environment'
        ? getRuntimeCommitMessageSettings(context.target, context.prefs, context.connectionId)
        : {}),
      ...(overrides?.sourceControlAiResolvedParams
        ? { sourceControlAiResolvedParams: overrides.sourceControlAiResolvedParams }
        : {}),
      ...(overrides?.sourceControlAi ? { sourceControlAi: overrides.sourceControlAi } : {}),
      ...(overrides?.agentCmdOverrides ? { agentCmdOverrides: overrides.agentCmdOverrides } : {})
    },
    GENERATION_TIMEOUT
  )
}

export function generateRuntimeCommitMessage(
  context: RuntimeGitContext,
  overrides?: RuntimeGenerateCommitMessageOverrides
): Promise<RuntimeGenerateCommitMessageResult> {
  return generate(context, 'commitMessage', 'git.generateCommitMessage', {}, overrides)
}

export async function cancelRuntimeGenerateCommitMessage(
  context: RuntimeGitContext
): Promise<void> {
  await callRuntimeGit(context, 'git.cancelGenerateCommitMessage', {}, CANCEL_TIMEOUT)
}

export function generateRuntimePullRequestFields(
  context: RuntimeGitContext,
  input: RuntimePullRequestGenerationInput,
  overrides?: RuntimeGeneratePullRequestFieldsOverrides
): Promise<RuntimeGeneratePullRequestFieldsResult> {
  return generate(context, 'pullRequest', 'git.generatePullRequestFields', input, overrides)
}

export async function cancelRuntimeGeneratePullRequestFields(
  context: RuntimeGitContext
): Promise<void> {
  await callRuntimeGit(context, 'git.cancelGeneratePullRequestFields', {}, CANCEL_TIMEOUT)
}
