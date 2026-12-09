import { runClaudeBackgroundAttempts } from '../../shared/claude-background-run-isolation'
import {
  cleanGeneratedText,
  stripPrefilledReasoningPreamble,
  type CommandTemplateBackslash
} from '../../shared/commit-message-prompt'
import { isCustomAgentId } from '../../shared/commit-message-agent-spec'
import {
  planCommitMessageGeneration,
  type CommitMessagePlan
} from '../../shared/commit-message-plan'
import type { ResolvedSourceControlAiGenerationParams } from '../../shared/source-control-ai'
import { openCodeVariantRetryPlan } from '../../shared/opencode-generation-command'
import type { AgentGenerationFailureOutput } from './agent-failure-output'
import { cursorUnsupportedTrustRetryPlan } from './cursor-unsupported-trust-retry'
import { runLocalPlanForAgent } from './source-control-local-generation'
import { runRemoteSourceControlPlan } from './source-control-remote-generation'
import type {
  CommitMessageGenerationTarget,
  InternalTextGenerationResult,
  SpawnSourceControlAgent,
  TextGenerationOperation
} from './source-control-text-generation-types'

type GenerateParams = ResolvedSourceControlAiGenerationParams

export function commandBackslashMode(
  target: CommitMessageGenerationTarget,
  platform: NodeJS.Platform = process.platform
): CommandTemplateBackslash {
  return platform === 'win32' && target.kind === 'local' && !target.wslDistro ? 'literal' : 'escape'
}

function claudeEffortRefused(failure: AgentGenerationFailureOutput | undefined): boolean {
  return (
    typeof failure?.exitCode === 'number' &&
    failure.exitCode !== 0 &&
    failure.stderr.includes("unknown option '--effort'")
  )
}

export async function runGenerationRequest(input: {
  params: GenerateParams
  prompt: string
  target: CommitMessageGenerationTarget
  emptyResultName: string
  operation: TextGenerationOperation
  spawnAgent: SpawnSourceControlAgent
}): Promise<InternalTextGenerationResult> {
  const params = { ...input.params, backslash: commandBackslashMode(input.target) }
  const planned = planCommitMessageGeneration(params, input.prompt)
  if (!planned.ok) {
    return { success: false, error: planned.error }
  }
  const plan = planned.plan
  const execute = (plan: CommitMessagePlan): Promise<InternalTextGenerationResult> =>
    input.target.kind === 'remote'
      ? runRemoteSourceControlPlan({
          plan,
          target: input.target,
          emptyResultName: input.emptyResultName,
          operation: input.operation
        })
      : runLocalPlanForAgent({
          agentId: input.params.agentId,
          plan,
          target: input.target,
          emptyResultName: input.emptyResultName,
          operation: input.operation,
          spawnAgent: input.spawnAgent
        })
  const runClaudeAttempts = (
    attemptParams: typeof params,
    firstPlan: CommitMessagePlan | null
  ): Promise<InternalTextGenerationResult> =>
    runClaudeBackgroundAttempts({
      agentId: input.params.agentId,
      run: (strictMcp): Promise<InternalTextGenerationResult> => {
        if (strictMcp && firstPlan) {
          return execute(firstPlan)
        }
        const retry = planCommitMessageGeneration(attemptParams, input.prompt, { strictMcp })
        return retry.ok
          ? execute(retry.plan)
          : Promise.resolve({ success: false, error: retry.error })
      },
      failedExit: (outcome) => (outcome.success ? undefined : outcome.failureOutput)
    })
  let result = await runClaudeAttempts(params, plan)
  // Why: Claude Code before 2.1.38 has no --effort, so a task carrying a thinking level retries without it.
  if (
    !result.success &&
    input.params.agentId === 'claude' &&
    params.thinkingLevel &&
    claudeEffortRefused(result.failureOutput)
  ) {
    result = await runClaudeAttempts({ ...params, thinkingLevel: undefined }, null)
  }
  if (
    input.operation !== 'jira-issue-summary' &&
    !result.success &&
    input.params.agentId === 'opencode'
  ) {
    const retry = openCodeVariantRetryPlan(plan, result.failureOutput?.stderr ?? '')
    if (retry) {
      result = await execute(retry)
    }
  }
  if (!result.success && input.params.agentId === 'cursor') {
    const retry = cursorUnsupportedTrustRetryPlan(plan, result.failureOutput)
    if (retry) {
      result = await execute(retry)
    }
  }
  // Why: only a custom command runs a raw model whose chat template can swallow
  // the opening think tag; a built-in agent's message may just mention the tag.
  // PR fields are JSON, so they strip only when parsing fails instead.
  if (
    !result.success ||
    !isCustomAgentId(input.params.agentId) ||
    input.operation === 'pull-request-fields' ||
    input.operation === 'jira-issue-summary'
  ) {
    return result
  }
  const answer = stripPrefilledReasoningPreamble(result.rawOutput)
  if (answer === result.rawOutput) {
    return result
  }
  const rawOutput = cleanGeneratedText(
    answer,
    input.operation === 'dictation-cleanup' ? 'prose' : 'git'
  )
  return rawOutput
    ? { ...result, rawOutput }
    : { success: false, error: `${plan.label} returned an empty ${input.emptyResultName}.` }
}
