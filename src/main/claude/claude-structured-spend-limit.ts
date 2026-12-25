import type { ClaudeStructuredSdkOptions } from './claude-structured-launch-resolution'

const BUDGET_FLAG = 'max-budget-usd'

/** Tools that start another agent, now or later. Each has its own reply in progress, which the
 *  budget can't stop; `Task` is what older versions call `Agent`. */
const AGENT_STARTING_TOOLS = ['Agent', 'Task', 'Workflow', 'RemoteTrigger', 'CronCreate']

/** Launch options whose process stops once `maxBudgetUsd` is spent. A lower budget among the
 *  person's own launch arguments stays in force. */
export function claudeSpendLimitedOptions(
  { extraArgs, ...options }: ClaudeStructuredSdkOptions,
  maxBudgetUsd: number
): ClaudeStructuredSdkOptions {
  const { [BUDGET_FLAG]: configured, 'fallback-model': _fallback, ...otherArgs } = extraArgs ?? {}
  const configuredUsd = Number(configured ?? Number.NaN)
  return {
    ...options,
    extraArgs: otherArgs,
    maxBudgetUsd: configuredUsd > 0 ? Math.min(configuredUsd, maxBudgetUsd) : maxBudgetUsd,
    disallowedTools: [...(options.disallowedTools ?? []), ...AGENT_STARTING_TOOLS]
  }
}
